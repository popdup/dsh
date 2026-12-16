// Host half of dsh-session-manager.
// One route, POST /api-session-manager:
//   { action: 'list' }                              -> fast all-session headers + folded titles
//   { action: 'metadata',  ids: string[] }           -> lazy fallback titles / exact activity times
//   { action: 'detail',    id: string }              -> one session's briefing (counts, usage, timeline)
//   { action: 'archive',   ids: string[] }           -> batch archive (stops running activity)
//   { action: 'unarchive', ids: string[] }           -> batch restore
//   { action: 'move',      id, workspaceId?, path? } -> migrate a session into another project
//
// Data sources: sessionQuery (live-preferred corpus of every persisted session
// log) and workspaceRegistry (workspace accounting + the global archive set).
// List deliberately avoids replaying every raw session log. It uses the
// sessionQuery batch title projection for the initial view, then the client
// requests complete-log fallback metadata only for rows it has rendered.

import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';

const META_TTL_MS = 30_000;
const MAX_METADATA_IDS = 50;
const METADATA_CONCURRENCY = 6;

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

async function mapConcurrent(values, limit, work) {
  const results = new Array(values.length);
  let next = 0;
  async function worker() {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await work(values[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

async function titlesOf(sessionQuery, ids) {
  if (typeof sessionQuery.readTitleSnapshots !== 'function') return new Map();
  try {
    const results = await sessionQuery.readTitleSnapshots(ids);
    const map = new Map();
    for (const result of results) {
      if (result?.status !== 'fulfilled' || !result.value) continue;
      const id = result.sessionId;
      const title = result.value.title;
      if (typeof id === 'string' && title && typeof title.title === 'string') {
        map.set(id, { title: title.title, updatedAt: toMs(title.updatedAt) });
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

export async function metadataFor(ctx, rawIds) {
  const sessionQuery = ctx.get('sessionQuery');
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [])
    .filter((id) => typeof id === 'string' && id.length > 0))].slice(0, MAX_METADATA_IDS);
  const values = await mapConcurrent(ids, METADATA_CONCURRENCY, async (id) => {
    const meta = await metaOf(sessionQuery, id, false);
    return { id, title: meta.title, titleExplicit: meta.explicit, updatedAt: meta.updatedAt || null };
  });
  return { items: values, truncated: ids.length < (Array.isArray(rawIds) ? rawIds.length : 0) };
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
        path: typeof workspace.path === 'string' ? workspace.path : null,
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

  // One cancellable corpus observation folds all explicit titles. This is much
  // cheaper than a readSession() for every row, which replays whole logs.
  const titleMap = await titlesOf(sessionQuery, records
    .map((record) => record?.header?.id)
    .filter((id) => typeof id === 'string'));
  const items = [];
  for (const record of records) {
    const header = record?.header;
    const id = typeof header?.id === 'string' ? header.id : null;
    if (id === null) continue;
    const batchTitle = titleMap.get(id);
    const cached = metaCache.get(id);
    const meta = batchTitle ?? (!record.live && cached ? cached : null);
    const workspace = workspaceOfSession.get(id) ?? null;
    items.push({
      id,
      title: meta?.title ?? '',
      titleExplicit: batchTitle !== undefined || cached?.explicit === true,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
      updatedAt: (meta?.updatedAt ?? 0) > 0 ? meta.updatedAt : (typeof header.createdAt === 'number' ? header.createdAt : null),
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

// ---- briefing ----

const SNIPPET_LIMIT = 320;
const MAX_TIMELINE = 24;
const MAX_PROMPTS = 8;

function clip(text, limit) {
  const body = String(text ?? '').replace(/\s+/gu, ' ').trim();
  return body.length > limit ? `${body.slice(0, limit)}…` : body;
}

function isHumanMessage(event) {
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  const kind = data.source && typeof data.source === 'object' ? data.source.kind : undefined;
  return event.type === 'user/message' && (kind === undefined || kind === 'user');
}

// Fold one complete event log into the numbers a briefing shows: turn / step
// counts, model, token usage, tool distribution, and the recent dialogue.
export function briefOf(events, header) {
  const counts = {
    events: events.length,
    turns: 0,
    steps: 0,
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolErrors: 0,
  };
  const usage = { input: 0, output: 0, cacheRead: 0, reasoning: 0 };
  const tools = new Map();
  const prompts = [];
  const timeline = [];
  let model = null;
  let lastTime = 0;

  for (const event of events) {
    const time = toMs(event.time);
    if (time > lastTime) lastTime = time;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'turn/start') counts.turns += 1;
    else if (event.type === 'step/start') counts.steps += 1;
    else if (event.type === 'assistant/message') {
      counts.assistantMessages += 1;
      const text = textOfBlocks(data.message?.content).trim();
      if (text.length > 0) {
        timeline.push({ role: 'assistant', time, text: clip(text, SNIPPET_LIMIT) });
      }
      const used = data.usage && typeof data.usage === 'object' ? data.usage : null;
      if (used) {
        usage.input += typeof used.inputTokens === 'number' ? used.inputTokens : 0;
        usage.output += typeof used.outputTokens === 'number' ? used.outputTokens : 0;
        usage.cacheRead += typeof used.cacheReadTokens === 'number' ? used.cacheReadTokens : 0;
        usage.reasoning += typeof used.reasoningTokens === 'number' ? used.reasoningTokens : 0;
      }
    } else if (event.type === 'tool/call') {
      counts.toolCalls += 1;
      const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : '（未知工具）';
      tools.set(name, (tools.get(name) ?? 0) + 1);
    } else if (event.type === 'tool/result') {
      if (data.error) counts.toolErrors += 1;
    } else if (event.type === 'request/header') {
      const config = data.header && typeof data.header.config === 'object' ? data.header.config : null;
      if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
        model = { provider: config.provider, model: config.model };
      }
    } else if (isHumanMessage(event)) {
      const text = textOfBlocks(data.content).trim();
      if (text.length > 0) {
        counts.userMessages += 1;
        prompts.push({ time, text: clip(text, SNIPPET_LIMIT * 2) });
        timeline.push({ role: 'user', time, text: clip(text, SNIPPET_LIMIT) });
      }
    }
  }

  const toolList = [...tools.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    counts,
    usage: { ...usage, total: usage.input + usage.output },
    model,
    agentPreset: typeof header?.agentPreset === 'string' ? header.agentPreset : null,
    tools: toolList.slice(0, 12),
    otherTools: Math.max(0, toolList.length - 12),
    prompts: prompts.slice(-MAX_PROMPTS),
    timeline: timeline.slice(-MAX_TIMELINE),
    lastTime,
  };
}

function workspaceOfId(registry, id) {
  if (!registry || typeof registry.list !== 'function') return null;
  for (const workspace of registry.list()) {
    const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [];
    if (ids.includes(id)) {
      return {
        id: workspace.id,
        title: typeof workspace.title === 'string' ? workspace.title : String(workspace.id),
        path: typeof workspace.path === 'string' ? workspace.path : null,
      };
    }
  }
  return null;
}

export async function sessionDetail(ctx, rawId) {
  const id = typeof rawId === 'string' ? rawId : '';
  if (id.length === 0) throw new Error('missing id');
  const sessionQuery = ctx.get('sessionQuery');
  const registry = ctx.get('workspaceRegistry');
  if (!sessionQuery || typeof sessionQuery.readSession !== 'function') {
    throw new Error('sessionQuery service unavailable');
  }
  const snapshot = await sessionQuery.readSession(id);
  const header = snapshot.session ?? {};
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  const folded = foldTitle(events);
  const archivedIds = registry && Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : [];
  return {
    id,
    title: folded.title,
    titleExplicit: folded.explicit,
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
    updatedAt: folded.updatedAt,
    live: false,
    archived: archivedIds.includes(id),
    origin: typeof header.origin === 'string' ? header.origin : null,
    workspace: workspaceOfId(registry, id),
    inheritedEventCount: typeof snapshot.inheritedEventCount === 'number' ? snapshot.inheritedEventCount : 0,
    ...briefOf(events, header),
  };
}

// ---- move one session into another project ----

async function canonicalOf(path) {
  if (typeof path !== 'string' || path.length === 0) return null;
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function resolveTargetWorkspace(registry, body) {
  let target = null;
  if (typeof body.workspaceId === 'string' && body.workspaceId.length > 0) {
    target = registry.get(body.workspaceId) ?? null;
  }
  if (target === null && typeof body.path === 'string' && body.path.length > 0) {
    try {
      target = await registry.resolveByPath(body.path) ?? null;
    } catch {
      target = null;
    }
    if (target === null) target = await registry.create(body.path);
  }
  if (target === null) throw new Error('目标项目不存在：需要已有工作目录或已注册的工作区');
  return target;
}

function modelOfEvents(events) {
  let model = null;
  for (const event of events) {
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'request/header') {
      const config = data.header && typeof data.header.config === 'object' ? data.header.config : null;
      if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
        model = { provider: config.provider, model: config.model };
      }
    } else if (event.type === 'assistant/message') {
      const source = data.message && typeof data.message.source === 'object' ? data.message.source : null;
      if (source && typeof source.provider === 'string' && typeof source.model === 'string') {
        model = { provider: source.provider, model: source.model };
      }
    }
  }
  return model;
}

// Re-home one session log into another project. This follows the shipped
// DeepSeek-chat importer: a seeded creation carries the target workspace
// directory as `cwd`, the default (or recorded) agent preset is mounted so the
// moved history keeps its tools, and the handle is disposed so the new session
// is a stored one rather than a live agent.
async function createMigratedSession(ctx, id, newId, targetPath, events, header) {
  const agents = ctx.get('agents');
  const sessionData = ctx.get('sessionData');
  const presets = ctx.get('agentPresets');
  if (!agents || typeof agents.create !== 'function') throw new Error('agents service unavailable');
  const preset = typeof header?.agentPreset === 'string' && header.agentPreset.length > 0
    ? header.agentPreset
    : undefined;
  const model = modelOfEvents(events);
  const setup = async (agentCtx) => {
    if (presets && typeof presets.mount === 'function') await presets.mount(agentCtx, preset);
  };

  try {
    const handle = await agents.create({
      sessionId: newId,
      meta: { cwd: targetPath, ...(preset === undefined ? {} : { agentPreset: preset }) },
      seed: events,
      ...(model === null ? {} : { agentOptions: model }),
      setup,
    });
    try { await handle.dispose(); } catch { /* the stored session is what matters */ }
    return;
  } catch (error) {
    // Seeding a complete log can be refused by a deployment that only accepts
    // synthesized history; the platform's own fork still re-homes the log.
    if (typeof agents.createFromData !== 'function' || sessionData === undefined) throw error;
  }

  let data = null;
  const observationOf = ctx.get('sessionQuery');
  if (observationOf && typeof observationOf.observeSession === 'function') {
    let observation = null;
    try {
      observation = await observationOf.observeSession(id);
      const lastSeq = observation.events && observation.events.length > 0
        ? observation.events[observation.events.length - 1].seq
        : null;
      if (lastSeq !== null) {
        data = await observation.data.fork(newId, { at: lastSeq, meta: { cwd: targetPath } });
      }
    } catch {
      data = null;
    } finally {
      try { observation?.dispose?.(); } catch { /* lease already released */ }
    }
  }
  if (data === null) {
    if (typeof sessionData.create !== 'function') throw new Error('sessionData service unavailable');
    data = await sessionData.create(newId, {
      cwd: targetPath,
      ...(typeof header?.createdAt === 'number' ? { createdAt: header.createdAt } : {}),
      isSeeded: false,
    }, { seed: events });
  }
  const handle = await agents.createFromData(data, { mode: 'create', setup });
  try { await handle.dispose(); } catch { /* the stored session is what matters */ }
}

export async function moveSession(ctx, body) {
  const id = typeof body.id === 'string' ? body.id : '';
  if (id.length === 0) throw new Error('missing id');
  const registry = ctx.get('workspaceRegistry');
  const sessionQuery = ctx.get('sessionQuery');
  if (!registry || typeof registry.create !== 'function') throw new Error('workspaceRegistry service unavailable');
  if (!sessionQuery || typeof sessionQuery.readSession !== 'function') throw new Error('sessionQuery service unavailable');

  const target = await resolveTargetWorkspace(registry, body);
  const snapshot = await sessionQuery.readSession(id);
  const header = snapshot.session ?? {};
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  if (header.origin === 'subagent') throw new Error('子代理会话不能迁移到其他项目');
  if (events.length === 0) throw new Error('该会话没有内容可迁移');

  const sourcePath = typeof header.cwd === 'string' ? header.cwd : null;
  const canonicalSource = await canonicalOf(sourcePath);
  if (canonicalSource !== null && canonicalSource === target.path) {
    return {
      moved: false,
      reason: 'same-project',
      target: { id: target.id, title: target.title, path: target.path },
    };
  }

  const newId = `session-${randomUUID()}`;
  await createMigratedSession(ctx, id, newId, target.path, events, header);
  await target.attachSession(newId);
  await registry.unarchiveSession(newId);

  // The old copy leaves every grouping surface (sidebar included) and its
  // running work is stopped; its log stays recoverable through 已归档.
  let archivedSource = false;
  let archiveError = null;
  try {
    await registry.archiveSession(id, { stopActivity: true });
    archivedSource = true;
  } catch (error) {
    archiveError = String(error && error.message ? error.message : error);
  }
  return {
    moved: true,
    id: newId,
    sourceId: id,
    archivedSource,
    archiveError,
    target: { id: target.id, title: target.title, path: target.path },
    sourcePath,
  };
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
        if (action === 'metadata') {
          const ids = Array.isArray(body.ids) ? body.ids : [];
          if (ids.length === 0) {
            sendJson(res, 400, { ok: false, error: 'missing ids' });
            return;
          }
          sendJson(res, 200, { ok: true, value: await metadataFor(ctx, ids) });
          return;
        }
        if (action === 'detail') {
          sendJson(res, 200, { ok: true, value: await sessionDetail(ctx, body.id) });
          return;
        }
        if (action === 'move') {
          sendJson(res, 200, { ok: true, value: await moveSession(ctx, body) });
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
