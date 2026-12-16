const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;
global.IS_REACT_ACT_ENVIRONMENT = true;
const flat = (children) => {
  const out = [];
  const walk = (node) => {
    if (node === null || node === undefined || node === false) return;
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.props) walk(node.props.children);
  };
  walk(children);
  return out.join(' ');
};

let factory = null;
global.window = { __ModuleLoader__: { load: ({ factory: f }) => { factory = f; } }, addEventListener(){}, removeEventListener(){}, setTimeout: (...a)=>setTimeout(...a) };
global.localStorage = { store: new Map(), getItem(k){return this.store.has(k)?this.store.get(k):null;}, setItem(k,v){this.store.set(k,String(v));} };

const LIST = { asOf: 1, workspaces: [], items: [
  { id:'session-a', title:'B 会话', cwd:'/work/b', createdAt:1, updatedAt:3, live:false, archived:false, workspace:{id:'ws-b',title:'B'} },
  { id:'session-d', title:'C 会话', cwd:'/work/c', createdAt:1, updatedAt:2, live:false, archived:false, workspace:{id:'ws-c',title:'C'} },
] };
global.fetch = async (_u, init) => {
  const body = JSON.parse(init.body);
  (global.bodies = global.bodies || []).push(body);
  if (body.action === 'list') return { json: async () => ({ ok:true, value: LIST }) };
  if (body.action === 'move') return { json: async () => ({ ok:true, value: { moved:true, id:'session-new', target:{ id:'ws-c', path: body.path } } }) };
  return { json: async () => ({ ok:true, value: {} }) };
};

require('../client.js');
const api = factory((n) => { if (n === 'react') return React; throw new Error(n); });
let mainRender; api.apply({ slots: { inject(n, run){ run(); }, register(o,r){ if (o.name === 'main') mainRender = r; return ()=>{}; } }, get(){ return null; } });

(async () => {
  let renderer;
  await act(async () => { renderer = TestRenderer.create(mainRender({ ctx: { get: () => null } })); });

  // Turn on project grouping.
  const toggle = renderer.root.findAll((n) => n.type === 'button' && flat(n.props.children).includes('按项目分组'))[0];
  await act(async () => { toggle.props.onClick(); });

  const groups = renderer.root.findAll((n) => n.type === 'tr' && String(n.props.className||'').includes('dsm-group-row'));
  console.log('groups:', groups.map((g) => g.props.title));
  if (groups.length !== 2) throw new Error('expected two project groups');

  const rows = renderer.root.findAll((n) => n.type === 'tr' && typeof n.props.onDragStart === 'function');
  const rowA = rows.find((r) => String(r.props.title||'').includes('拖动'));
  const dataTransfer = { effectAllowed:'', dropEffect:'', setData(){}, getData(){ return ''; } };
  await act(async () => { rowA.props.onDragStart({ dataTransfer }); });

  const hint = renderer.root.findAll((n) => String(n.props.className||'').includes('dsm-drag-hint'));
  if (hint.length === 0) throw new Error('drag hint did not appear');

  const groupsNow = renderer.root.findAll((n) => n.type === 'tr' && String(n.props.className||'').includes('dsm-group-row'));
  const targetC = groupsNow.find((g) => String(g.props.title).startsWith('/work/c'));
  let prevented = false;
  await act(async () => { targetC.props.onDragOver({ preventDefault(){ prevented = true; }, dataTransfer }); });
  const groupsAfter = renderer.root.findAll((n) => n.type === 'tr' && String(n.props.className||'').includes('dsm-group-row'));
  console.log('classes after dragover:', groupsAfter.map((g) => g.props.className));
  const dragged = renderer.root.findAll((n) => n.type === 'tr' && String(n.props.className||'').includes('dsm-row-dragging'));
  console.log('dragging rows:', dragged.length);
  if (!prevented) throw new Error('drag over did not accept the drop');
  await act(async () => { targetC.props.onDrop({ preventDefault(){}, stopPropagation(){}, dataTransfer }); });

  const move = (global.bodies || []).find((b) => b.action === 'move');
  if (!move || move.path !== '/work/c' || move.id !== 'session-a') {
    throw new Error(`drop did not move the session: ${JSON.stringify(global.bodies)}`);
  }
  console.log('DRAG OK', JSON.stringify(move));
})().catch((error) => { console.error(error); process.exit(1); });
