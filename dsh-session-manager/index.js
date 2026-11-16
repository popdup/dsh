// Host half of dsh-session-manager.
// One route, POST /api-session-manager:
//   { action: 'list' }                              -> all workspace sessions + archive state
//   { action: 'archive',   ids: string[] }          -> batch archive (stops running activity)
//   { action: 'unarchive', ids: string[] }          -> batch restore
//
// Data sources: sessionQuery (live-preferred corpus of every persisted session
// log) and workspaceRegistry (workspace accounting + the global archive set).
// Per-session title / last-activity come from a light log read cached in
// memory; logs are immutable for archived sessions so the cache is safe, and
// live sessions re-read after a short TTL.

const META_TTL_MS = 30_000;

const TITLE_FALLBACK_LIMIT = 60;

// ---- tiny json helpers (same shape as dsh-input-brief) ----

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    return {};
  }
}

function textOfBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
    .join('');
}

function toMs(time) {
  return typeof time === 'number' && Number.isFinite(time)
    ? time
    : (typeof time === 'string' && time.length > 0 ? (Date.parse(time) || 0) : 0);
}

// Title fold: the newest explicit session/title event wins; otherwise the
// first real user input stands in. Mirrors the shipped foldSessionTitle
// precedence closely enough for a management list.
export function foldTitle(events) {
  let explicit = null;
  let firstUser = null;
  let lastMs = 0;
  for (const event of events) {
    const time = toMs(event.time);
    if (time > lastMs) lastMs = time;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'session/title' && typeof data.title === 'string' && data.title.trim().length > 0) {
      explicit = data.title.trim();
      continue;
    }
    if (firstUser === null && event.type === 'user/message') {
      const kind = data.source && typeof data.source === 'object' ? data.source.kind : undefined;
      if (kind === undefined || kind === 'user') {
        const text = textOfBlocks(data.content).trim();
        if (text.length > 0) firstUser = text;
      }
    }
  }
  const base = explicit ?? firstUser ?? '';
  const truncated = base.length > TITLE_FALLBACK_LIMIT;
  return {
    title: truncated ? `${base.slice(0, TITLE_FALLBACK_LIMIT)}…` : base,
    explicit: explicit !== null,
    updatedAt: lastMs,
  };
}

// ---- per-session metadata cache ----

const metaCache = new Map(); // id -> { title, explicit, updatedAt, readAt }

async function metaOf(sessionQuery, id, force) {
  const cached = metaCache.get(id);
  if (!force && cached && Date.now() - cached.readAt < META_TTL_MS) return cached;
  try {
    const snapshot = await sessionQuery.readSession(id);
    const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
    const folded = foldTitle(events);
    const meta = { ...folded, readAt: Date.now() };
    metaCache.set(id, meta);
    return meta;
  } catch {
    return cached ?? { title: '', explicit: false, updatedAt: 0, readAt: Date.now() };
  }
}

// ---- list ----

export async function listSessions(ctx) {
  const sessionQuery = ctx.get('sessionQuery');
  const registry = ctx.get('workspaceRegistry');
  if (!sessionQuery || typeof sessionQuery.listSessions !== 'function') {
    throw new Error('sessionQuery service unavailable');
  }
  const records = await sessionQuery.listSessions();

  const workspaces = [];
  const workspaceOfSession = new Map(); // sessionId -> { id, title }
  if (registry && typeof registry.list === 'function') {
    for (const workspace of registry.list()) {
      const entry = {
        id: workspace.id,
        title: typeof workspace.title === 'string' ? workspace.title : String(workspace.id),
      };
      workspaces.push(entry);
      const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [];
      for (const id of ids) {
        if (typeof id === 'string' && !workspaceOfSession.has(id)) workspaceOfSession.set(id, entry);
      }
    }
  }
  const archivedIds = registry && Array.isArray(registry.archivedSessionIds)
    ? registry.archivedSessionIds
    : [];
  const archivedSet = new Set(archivedIds);

  const items = [];
  for (const record of records) {
    const header = record?.header;
    const id = typeof header?.id === 'string' ? header.id : null;
    if (id === null) continue;
    const meta = await metaOf(sessionQuery, id, record.live === true);
    const workspace = workspaceOfSession.get(id) ?? null;
    items.push({
      id,
      title: meta.title,
      titleExplicit: meta.explicit,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
      updatedAt: meta.updatedAt > 0 ? meta.updatedAt : (typeof header.createdAt === 'number' ? header.createdAt : null),
      live: record.live === true,
      persisted: record.persisted !== false,
      origin: typeof header.origin === 'string' ? header.origin : null,
      archived: archivedSet.has(id),
      workspace: workspace === null ? null : { id: workspace.id, title: workspace.title },
    });
  }
  // Most recently active first; sessions without any timestamp keep list order at the end.
  items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return {
    items,
    workspaces,
    archivedTotal: archivedIds.length,
    asOf: Date.now(),
  };
}

// ---- batch archive / restore ----

async function batchRegistry(registry, ids, verb) {
  if (!registry || typeof registry.archiveSession !== 'function' || typeof registry.unarchiveSession !== 'function') {
    throw new Error('workspaceRegistry service unavailable');
  }
  const results = [];
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0) continue;
    try {
      if (verb === 'archive') await registry.archiveSession(id, { stopActivity: true });
      else await registry.unarchiveSession(id);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: String(error && error.message ? error.message : error) });
    }
  }
  const failed = results.filter((entry) => !entry.ok);
  return { results, okCount: results.length - failed.length, failedCount: failed.length };
}

// ---- route ----

export const inject = ['webServer', 'sessionQuery', 'workspaceRegistry'];

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api-session-manager',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        const action = body.action;
        if (action === 'list') {
          sendJson(res, 200, { ok: true, value: await listSessions(ctx) });
          return;
        }
        if (action === 'archive' || action === 'unarchive') {
          const ids = Array.isArray(body.ids) ? body.ids : [];
          if (ids.length === 0) {
            sendJson(res, 400, { ok: false, error: 'missing ids' });
            return;
          }
          const value = await batchRegistry(ctx.get('workspaceRegistry'), ids, action);
          sendJson(res, 200, { ok: true, value });
          return;
        }
        sendJson(res, 400, { ok: false, error: `unknown action '${String(action)}'` });
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) });
      }
    },
  }), 'webserver /api-session-manager');
}
