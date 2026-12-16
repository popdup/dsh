// Smoke test for the host half's move / detail actions against fake services.
import assert from 'node:assert';

const events = [
  { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
  { type: 'step/start', seq: 1, time: 1001, data: { turn: 1, step: 1 } },
  { type: 'user/message', seq: 2, time: 1002, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'C 的事' }] } },
  { type: 'request/header', seq: 3, time: 1003, data: { header: { config: { provider: 'deepseek', model: 'v4' } }, reason: 'initial' } },
  { type: 'assistant/message', seq: 4, time: 1004, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'v4' }, content: [{ type: 'text', text: '收到' }] }, stream: [], usage: { inputTokens: 10, outputTokens: 5 } } },
  { type: 'turn/end', seq: 5, time: 1005, data: { turn: 1, reason: { kind: 'completed' } } },
];

function makeCtx({ header = {}, listSessionIds = ['session-a'] } = {}) {
  const record = { created: null, attached: [], archived: [], unarchived: [], mounted: [], disposed: false };
  const services = {
    sessionQuery: {
      readSession: async (id) => ({
        session: { version: 4, id, createdAt: 900, cwd: '/work/b', isSeeded: false, agentPreset: 'standard', ...header },
        inheritedEventCount: 0,
        events,
      }),
    },
    workspaceRegistry: {
      archivedSessionIds: ['src-archived'],
      list: () => [{ id: 'ws-b', title: '项目B', path: '/work/b', sessionIds: listSessionIds }],
      get: (id) => (id === 'ws-c' ? workspace : undefined),
      resolveByPath: async (path) => (path === '/work/c' ? workspace : undefined),
      create: async () => workspace,
      unarchiveSession: async (id) => { record.unarchived.push(id); },
      archiveSession: async (id, options) => { record.archived.push({ id, options }); },
    },
    agents: {
      create: async (options) => {
        record.created = options;
        return { dispose: async () => { record.disposed = true; } };
      },
      createFromData: async () => { throw new Error('createFromData should not be reached'); },
    },
    agentPresets: {
      mount: async (ctx, id) => { record.mounted.push(id); },
    },
  };
  const workspace = {
    id: 'ws-c',
    title: '项目C',
    path: '/work/c',
    attachSession: async (id) => { record.attached.push(id); },
  };
  return { record, ctx: { get: (key) => services[key] } };
}

const { moveSession, sessionDetail } = await import('../index.js');

// Happy path: session in B moves into C.
{
  const { ctx, record } = makeCtx();
  const moved = await moveSession(ctx, { id: 'session-a', path: '/work/c' });
  assert.equal(moved.moved, true);
  assert.equal(moved.target.path, '/work/c');
  assert.equal(moved.archivedSource, true);
  assert.equal(moved.archiveError, null);
  assert.ok(moved.id.startsWith('session-'), 'a new session id is minted');

  const created = record.created;
  assert.ok(created, 'agents.create was called');
  assert.equal(created.sessionId, moved.id);
  assert.equal(created.meta.cwd, '/work/c', 'the new header cwd is the target project');
  assert.equal(created.meta.agentPreset, 'standard');
  assert.deepEqual(created.seed, events, 'the whole log becomes the seed');
  assert.deepEqual(created.agentOptions, { provider: 'deepseek', model: 'v4' });
  assert.equal(typeof created.setup, 'function');
  await created.setup({}, {});
  assert.deepEqual(record.mounted, ['standard'], 'the agent preset is mounted in setup');
  assert.equal(record.disposed, true);
  assert.deepEqual(record.attached, [moved.id], 'the new session is attached to the target workspace');
  assert.deepEqual(record.unarchived, [moved.id]);
  assert.deepEqual(record.archived, [{ id: 'session-a', options: { stopActivity: true } }], 'the source is archived with its work stopped');
  console.log('  move: ok');
}

// Dropping onto the project the session already belongs to changes nothing.
{
  const { ctx, record } = makeCtx({ header: { cwd: '/work/c' } });
  const same = await moveSession(ctx, { id: 'session-a', path: '/work/c' });
  assert.equal(same.moved, false);
  assert.equal(same.reason, 'same-project');
  assert.equal(record.created, null);
  assert.deepEqual(record.archived, []);
  console.log('  same project: ok');
}

// A subagent session cannot be re-homed.
{
  const { ctx } = makeCtx({ header: { origin: 'subagent' } });
  await assert.rejects(() => moveSession(ctx, { id: 'session-a', path: '/work/c' }), /子代理/);
  console.log('  subagent refusal: ok');
}

// A target that is neither configured nor creatable is refused.
{
  const { ctx } = makeCtx();
  const broken = { get: (key) => (key === 'workspaceRegistry'
    ? { ...ctx.get('workspaceRegistry'), resolveByPath: async () => undefined, create: async () => { throw new Error('ENOENT'); } }
    : ctx.get(key)) };
  await assert.rejects(() => moveSession(broken, { id: 'session-a', path: '/nope' }), /ENOENT/);
  console.log('  missing target: ok');
}

// Briefing folds counts, usage, tools, and the archive/workspace facts.
{
  const { ctx } = makeCtx();
  const detail = await sessionDetail(ctx, 'session-a');
  assert.equal(detail.counts.turns, 1);
  assert.equal(detail.counts.steps, 1);
  assert.equal(detail.counts.userMessages, 1);
  assert.equal(detail.counts.assistantMessages, 1);
  assert.equal(detail.usage.input, 10);
  assert.equal(detail.usage.total, 15);
  assert.deepEqual(detail.model, { provider: 'deepseek', model: 'v4' });
  assert.equal(detail.workspace.title, '项目B');
  assert.equal(detail.archived, false);
  assert.equal(detail.agentPreset, 'standard');
  assert.equal(detail.timeline.length, 2);
  assert.equal(detail.prompts.length, 1);
  console.log('  detail: ok');
}

// Fallback: a deployment that refuses to seed a complete log still re-homes it
// through session-data creation plus createFromData.
{
  const { ctx } = makeCtx();
  const record = { createdFromData: null, seeded: null };
  const fallback = {
    get: (key) => {
      if (key === 'agents') {
        return {
          create: async () => { throw new Error('seeding a complete log is refused'); },
          createFromData: async (data, options) => { record.createdFromData = { data, options }; return { dispose: async () => {} }; },
        };
      }
      if (key === 'sessionData') {
        return { create: async (id, meta, options) => { record.seeded = { id, meta, options }; return { id }; } };
      }
      if (key === 'sessionQuery' && false) return null;
      return ctx.get(key);
    },
  };
  const moved = await moveSession(fallback, { id: 'session-a', path: '/work/c' });
  assert.equal(moved.moved, true);
  assert.ok(record.seeded, 'session data was created from the seed');
  assert.equal(record.seeded.meta.cwd, '/work/c');
  assert.deepEqual(record.seeded.options.seed, events);
  assert.ok(record.createdFromData, 'createFromData took the new data over');
  assert.equal(record.createdFromData.options.mode, 'create');
  assert.equal(typeof record.createdFromData.options.setup, 'function');
  console.log('  fallback path: ok');
}

console.log('HOST OK');
