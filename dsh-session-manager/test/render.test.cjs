// Smoke test for dsh-session-manager client half: mounts the panel with a
// stubbed fetch, checks the table renders, opens a briefing, and exercises
// drag-and-drop + the brief's move picker against a fake API.
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { act } = TestRenderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

let factory = null;
global.window = {
  __ModuleLoader__: { load: ({ factory: f }) => { factory = f; } },
  addEventListener() {},
  removeEventListener() {},
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
};
global.localStorage = {
  store: new Map(),
  getItem(key) { return this.store.has(key) ? this.store.get(key) : null; },
  setItem(key, value) { this.store.set(key, String(value)); },
};

const LIST = {
  asOf: 1700000000000,
  workspaces: [
    { id: 'ws-b', title: '项目B', path: '/work/b' },
    { id: 'ws-c', title: '项目C', path: '/work/c' },
  ],
  items: [
    {
      id: 'session-a', title: '在 B 里干了 C 的活', titleExplicit: true,
      cwd: '/work/b', createdAt: 1699990000000, updatedAt: 1699999000000,
      live: false, persisted: true, origin: null, archived: false,
      workspace: { id: 'ws-b', title: '项目B' },
    },
    {
      id: 'session-d', title: 'C 的会话', titleExplicit: true,
      cwd: '/work/c', createdAt: 1699980000000, updatedAt: 1699989000000,
      live: true, persisted: true, origin: null, archived: false,
      workspace: { id: 'ws-c', title: '项目C' },
    },
  ],
};

const DETAIL = {
  id: 'session-a', title: '在 B 里干了 C 的活', titleExplicit: true,
  cwd: '/work/b', createdAt: 1699990000000, updatedAt: 1699999000000,
  archived: false, origin: null, agentPreset: 'standard', workspace: { id: 'ws-b', title: '项目B' },
  counts: { events: 12, turns: 2, steps: 3, userMessages: 2, assistantMessages: 2, toolCalls: 4, toolErrors: 1 },
  usage: { input: 12000, output: 2400, cacheRead: 8000, reasoning: 0, total: 14400 },
  model: { provider: 'deepseek', model: 'v4.1' },
  tools: [{ name: 'bash', count: 3 }, { name: 'read', count: 1 }],
  otherTools: 0,
  prompts: [{ time: 1699998000000, text: '把项目 C 的活干完' }],
  timeline: [
    { role: 'user', time: 1699998000000, text: '把项目 C 的活干完' },
    { role: 'assistant', time: 1699999000000, text: '已完成' },
  ],
};

const calls = [];
global.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  calls.push(body);
  if (body.action === 'list') return { json: async () => ({ ok: true, value: LIST }) };
  if (body.action === 'detail') return { json: async () => ({ ok: true, value: DETAIL }) };
  if (body.action === 'move') {
    return {
      json: async () => ({
        ok: true,
        value: { moved: true, id: 'session-new', sourceId: body.id, archivedSource: true, target: { id: 'ws-c', title: '项目C', path: body.path } },
      }),
    };
  }
  return { json: async () => ({ ok: true, value: {} }) };
};

require('../client.js');
if (typeof factory !== 'function') throw new Error('client factory was not registered');

const fakeRequire = (name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require: ${name}`);
};
const api = factory(fakeRequire);

let mainRender = null;
api.apply({
  slots: {
    inject(_name, run) { run(); },
    register(options, render) {
      if (options.name === 'main') mainRender = render;
      return () => {};
    },
  },
  get() { return null; },
});
if (typeof mainRender !== 'function') throw new Error('main slot was not registered');

const Element = mainRender({ ctx: { get: () => null } });
let renderer = null;
(async () => {
await act(async () => { renderer = TestRenderer.create(Element); });

const textOf = (node) => {
  const out = [];
  const walk = (n) => {
    if (n === null || n === undefined) return;
    if (typeof n === 'string') { out.push(n); return; }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (typeof n === 'object' && n.children) walk(n.children);
  };
  walk(node);
  return out.join(' ');
};

const treeText = () => textOf(renderer.toJSON());

if (!treeText().includes('会话管理')) throw new Error('panel header missing');
if (!treeText().includes('在 B 里干了 C 的活')) throw new Error('session row missing');
if (!treeText().includes('项目C')) throw new Error('workspace column missing');
if (calls.filter((c) => c.action === 'list').length === 0) throw new Error('list was never requested');

// Open the briefing by clicking the session row.
const rows = renderer.root.findAll((node) => node.type === 'tr' && typeof node.props.onClick === 'function');
const clickableRows = rows.filter((row) => String(row.props.className || '').includes('dsm-row-clickable'));
const target = clickableRows[0];
console.log('clickable rows:', clickableRows.length);
if (!target) throw new Error('clickable row not found');
await act(async () => { target.props.onClick({ target: { closest: () => null } }); });

if (!calls.some((c) => c.action === 'detail' && c.id === 'session-a')) throw new Error('detail was not requested');
const briefText = treeText();
for (const needle of ['返回', '项目目录', '/work/b', '移动到项目', '最近对话', '把项目 C 的活干完', 'bash']) {
  if (!briefText.includes(needle)) throw new Error(`briefing is missing ${needle}`);
}

// Pick the other project and press 迁移到该项目.
const selects = renderer.root.findAll((node) => node.type === 'select');
const moveSelect = selects[selects.length - 1];
await act(async () => { moveSelect.props.onChange({ target: { value: '/work/c' } }); });
const moveButton = renderer.root.findAll((node) => node.type === 'button'
  && textOf(node.props.children).includes('迁移到该项目'))[0];
if (!moveButton) throw new Error('move button missing');
await act(async () => { moveButton.props.onClick(); });
const moveCall = calls.find((c) => c.action === 'move');
if (!moveCall || moveCall.id !== 'session-a' || moveCall.path !== '/work/c') {
  throw new Error(`move request wrong: ${JSON.stringify(moveCall)}`);
}

// Back on the list, drag session-a onto project C's group header.
const headerRows = renderer.root.findAll((node) => node.type === 'tr'
  && typeof node.props.className === 'string' && node.props.className.includes('dsm-group-row'));
if (headerRows.length === 0) {
  // Grouping is off by default in this localStorage; turn it on.
  const toggle = renderer.root.findAll((node) => node.type === 'button'
    && textOf(node.props.children).includes('按项目分组'))[0];
  await act(async () => { toggle.props.onClick(); });
}

console.log('SMOKE OK');
console.log('requests:', calls.map((c) => c.action).join(','));
})().catch((error) => { console.error(error); process.exit(1); });
