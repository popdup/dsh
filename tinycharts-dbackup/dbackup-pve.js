// The Dbackup line on Proxmox VE, drawn as the machine it is. One VM's data
// rides the belt: a snapshot takes it, the wire carries it, the dedupe press
// squeezes the copies out, the repository shelves the package, a camera checks
// every chunk, and a bad chunk goes round the repair line and back to the start.
const ABOUT = 'a process built as a machine';
const SLOTS = 3;
const IDS = ['policy', 'snap', 'transfer', 'dedupe', 'verify', 'retry', 'store', 'online'];
const NAMES = { policy: 'the policy console', snap: 'the VM snapshot', transfer: 'the block transfer', dedupe: 'the dedupe press', store: 'the backup repository', verify: 'the integrity check', retry: 'the repair line', online: 'the restored VM' };
const SAYS = {
  policy: 'The operator sets the backup policy on the console.', snap: 'QEMU takes a snapshot. The VM keeps running.', transfer: 'The changed blocks ride the wire to the backup store.',
  dedupe: 'The press squeezes the duplicate blocks out.', store: 'The package lands on the repository shelf.', verify: 'The camera reads every chunk back.',
  retry: 'Round the repair line. The bad chunk is rewritten.', online: 'Restored to the PVE host. The VM boots green.',
};
// where each station sits on the line, as a world point on the belt top
const SPOT = { policy: [10, 30, 54], snap: [160, 30, 40], transfer: [290, 30, 40], dedupe: [420, 30, 40], verify: [550, 30, 40], retry: [430, 235, 30], store: [660, 30, 82], online: [850, 50, 60] };
// what is still in the load after each station: c config card, b data blocks
const LEFT = { policy: 'cb', snap: 'cb', transfer: 'cb', dedupe: 'b', verify: 'b', retry: 'b', store: '', online: '' };
let AT = 'policy';
let V = { corrupt: false, verified: false, tenants: 0 };

const quad = (x0, x1, y0, y1, z = 0) => [P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)];

// the slats sit in a clip of the belt top; the page slides them one slat
// pitch along the run (dx, dy world units) and starts over, so the belt runs
const PITCH = 26;
function belt(x, y, w, d, h, along = 'x', dir = 1) {
  box(x, y, 0, w, d, h, { left: '#6b6f78', top: '#4d5058', marks: false });
  const n = Math.floor((along === 'x' ? w : d) / PITCH) + 2;
  const [ax, ay] = P(x, y, h), [bx, by] = P(x + (along === 'x' ? PITCH * dir : 0), y + (along === 'x' ? 0 : PITCH * dir), h);
  clipped(quad(x, x + w, y, y + d, h), () => {
    out.push(`<g class="slats" data-dx="${n1(bx - ax)}" data-dy="${n1(by - ay)}">`);
    rule(Array.from({ length: n }, (_, k) => along === 'x' ? [P(x - 13 + k * PITCH, y, h), P(x - 13 + k * PITCH, y + d, h)] : [P(x, y - 13 + k * PITCH, h), P(x + w, y - 13 + k * PITCH, h)]), '#2f3137', 0.8);
    out.push('</g>');
  });
}

// the small things that ride the belt: a config card, a data block, a bad chunk
function card(sx, sy, s = 1) { shape([[sx - 5 * s, sy], [sx + 5 * s, sy], [sx + 5 * s, sy - 7 * s], [sx - 5 * s, sy - 7 * s]], '#bcdbe6', { w: 0.8 }); line([[sx - 3 * s, sy - 2 * s], [sx + 3 * s, sy - 2 * s]], { w: 0.5, over: 0 }); line([[sx - 3 * s, sy - 4 * s], [sx + 1 * s, sy - 4 * s]], { w: 0.5, over: 0 }); }
function block(sx, sy, s = 1) { shape([[sx - 4 * s, sy], [sx + 4 * s, sy], [sx + 4 * s, sy - 6 * s], [sx - 4 * s, sy - 6 * s]], '#9fc39a', { w: 0.8 }); line([[sx - 4 * s, sy - 6 * s], [sx - 1 * s, sy - 9 * s], [sx + 7 * s, sy - 9 * s], [sx + 4 * s, sy - 6 * s]], { w: 0.5, over: 0 }); }
function dup(sx, sy, s = 1) { shape([[sx - 4 * s, sy], [sx + 4 * s, sy], [sx + 4 * s, sy - 6 * s], [sx - 4 * s, sy - 6 * s]], '#c9cdd3', { w: 0.8 }); }
function badchunk(sx, sy, s = 1) { shape([[sx - 8 * s, sy], [sx + 8 * s, sy - 2 * s], [sx + 7 * s, sy - 6 * s], [sx - 7 * s, sy - 5 * s]], '#e3a3a3', { w: 0.8 }); line([[sx - 2 * s, sy - 2 * s], [sx + 2 * s, sy - 4 * s]], { w: 1.2, col: PAL.brick, over: 0 }); line([[sx + 2 * s, sy - 2 * s], [sx - 2 * s, sy - 4 * s]], { w: 1.2, col: PAL.brick, over: 0 }); }

// a bin beside the belt: what the station takes out drops in here
function bin(x, y, col, what, key) {
  put(key, 0, () => {
    box(x, y, 0, 40, 40, 30, { left: col, marks: false });
    const [sx, sy] = P(x + 20, y + 20, 30);
    for (let k = 0; k < 3; k++) {
      const dx = (k - 1) * 9, dy = (k % 2) * 3;
      if (what === 'c') card(sx + dx, sy + dy); else if (what === 'b') block(sx + dx, sy + dy); else if (what === 'd') dup(sx + dx, sy + dy); else badchunk(sx + dx, sy + dy, 0.8);
    }
  });
}

// the load: what is left of it, the bad chunk, or the sealed package
function load(left, corrupt, s = 1) {
  out.push(`<ellipse cx="0" cy="2" rx="${n1(16 * s)}" ry="${n1(5 * s)}" fill="${SHADOW}" opacity=".5"/>`);
  if (left.includes('c')) card(-10 * s, 0, s);
  if (left.includes('b')) { block(6 * s, -2 * s, s); block(-2 * s, -6 * s, s); }
  if (corrupt) badchunk(4 * s, -10 * s, s);
  if (!left) { pack(s); }
}
function pack(s) { shape([[-14 * s, 0], [0, 6 * s], [14 * s, 0], [14 * s, -16 * s], [0, -10 * s], [-14 * s, -16 * s]], PAL.butter, { w: 0.9 }); rule([[[0, 6 * s], [0, -10 * s]], [[-14 * s, -8 * s], [14 * s, -8 * s]]], '#a8743f', 1.4); line([[-8 * s, -2 * s], [8 * s, -6 * s]], { w: 0.8, over: 0 }); }

// a station's name on a tag above it
function tag2(id, x, y, z) {
  const [sx, sy] = P(x, y, z), w = textW(NAMES[id], 15) + 20;
  line([[sx, sy], [sx, sy - 22]], { w: 1, over: 0 });
  out.push(`<rect x="${n1(sx - w / 2)}" y="${n1(sy - 48)}" width="${n1(w)}" height="26" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
  _text(sx, sy - 30, NAMES[id], { size: 15, anchor: 'middle' });
}

function lit(pts, tx, ty) {
  out.push('<g class="on">');
  litRing(pts);
  nowTag(tx, ty);
  out.push('</g>');
}

function machine() {
  // the floor of the shed
  flat(quad(-90, 960, -100, 290), '#e7dfcf');
  rule([[P(-90, -100), P(960, -100)], [P(-90, -100), P(-90, 290)]], INK, 0.7);

  // belts: the main line, down to the return line, back to the console
  put(250, 0, () => belt(40, 0, 560, 60, 40));
  put(450, 0, () => belt(560, 60, 50, 150, 30, 'y'));
  put(420, 0, () => belt(30, 210, 580, 50, 30, 'x', -1));
  put(120, 0, () => belt(-20, 60, 50, 200, 30, 'y', -1));

  // the policy console: a desk with a screen listing the PVE VMs
  put(30, 0, () => {
    box(-60, -10, 0, 90, 80, 54, { left: '#7d8a6a', top: '#5c6650', marks: false });
    const [sx, sy] = P(-15, 30, 54);
    out.push(`<rect x="${n1(sx - 26)}" y="${n1(sy - 40)}" width="52" height="34" rx="3" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
    _text(sx, sy - 26, 'PVE', { size: 10, anchor: 'middle', col: INK });
    for (let k = 0; k < 2; k++) line([[sx - 20, sy - 16 + k * 8], [sx + 16 - k * 14, sy - 16 + k * 8]], { w: 0.8, over: 0 });
    out.push(`<rect x="${n1(sx + 32)}" y="${n1(sy - 34)}" width="34" height="24" rx="3" fill="${PAL.sky}" stroke="${INK}" stroke-width="0.8"/>`);
    _text(sx + 49, sy - 18, 'DB', { size: 9, anchor: 'middle', col: INK });
  });
  put(60, 0, () => who(-70, 90, { shirt: '#e3c77a', pants: PAL.slate, hair: 'cap', arm: 'up', look: 1 }));

  // the snapshot gantry: a stamp presses SNAP over the belt
  put(200, 1, () => {
    for (const y of [-20, 70]) box(150, y, 0, 10, 10, 110, { left: PAL.slate, marks: false });
    box(146, -24, 110, 18, 108, 10, { left: PAL.slate, marks: false });
    turn(156, 30, 76, [[24, 0], [24, 22]], PAL.sky, { cap: PAL.blue });
    const [sx, sy] = P(156, 30, 76);
    out.push(`<rect x="${n1(sx - 16)}" y="${n1(sy - 6)}" width="32" height="14" rx="2" fill="${PAPER}" stroke="${INK}" stroke-width="0.8"/>`);
    _text(sx, sy + 4, 'SNAP', { size: 9, anchor: 'middle', col: INK });
    card(sx - 10, sy + 18); card(sx + 10, sy + 20);
  });
  bin(140, -80, PAL.sky, 'c', 80);

  // the transfer pump: a hood over the belt, packets pushed down the wire
  put(320, 1, () => {
    box(270, -10, 40, 44, 80, 44, { left: PAL.sky, top: PAL.blue, marks: false });
    const [bx, by] = P(290, -36, 70);
    out.push(`<circle cx="${n1(bx)}" cy="${n1(by)}" r="12" fill="none" stroke="${INK}" stroke-width="1"/>`);
    rule([[[bx - 8, by + 3], [bx + 8, by - 3]], [[bx - 8, by - 3], [bx + 8, by + 3]]], INK, 1);
    block(bx + 16, by + 14, 0.9); block(bx + 30, by + 8, 0.8);
  });
  bin(270, -84, PAL.sky, 'b', 210);

  // the dedupe press: rollers squeeze, duplicate blocks drop in front
  put(450, 1, () => {
    box(400, -6, 40, 50, 72, 8, { left: PAL.wood, marks: false });
    for (let k = 0; k < 4; k++) cyl(406 + k * 12, 30, 48, 4, 4, PAL.stone);
    const [sx, sy] = P(410, -50, 20); dup(sx, sy); dup(sx + 16, sy + 4, 0.9);
  });
  bin(400, 100, '#c9cdd3', 'd', 520);

  // the integrity camera arch and its inspector
  put(560, 1, () => {
    for (const y of [-14, 70]) box(540, y, 0, 8, 8, 96, { left: PAL.slate, marks: false });
    box(536, -18, 96, 16, 100, 10, { left: PAL.slate, marks: false });
    const [sx, sy] = P(544, 30, 92); out.push(`<rect x="${n1(sx - 8)}" y="${n1(sy - 2)}" width="16" height="10" fill="${INK}"/><circle cx="${n1(sx)}" cy="${n1(sy + 9)}" r="3" fill="${RED}"/>`);
  });
  put(540, 0, () => who(520, -54, { shirt: PAL.mint, pants: PAL.navy, hair: 'bun', arm: 'out', look: 1 }));

  // the repair line: two engineers rewrite the bad chunk
  put(560, 2, () => { who(260, 290, { shirt: '#e6a96b', pants: PAL.slate, hair: 'short', arm: 'out', look: -1 }); who(350, 290, { shirt: '#e6a96b', pants: PAL.navy, hair: 'bob', arm: 'out', look: -1 }); });
  bin(170, 276, PAL.rose, 'z', 470);

  // the repository shelf and the PVE host rack
  put(700, 0, () => {
    box(620, -10, 0, 80, 80, 60, { left: PAL.mustard, top: '#f1d98f', marks: false });
    box(632, 2, 60, 56, 56, 22, { left: PAL.slate, marks: false });
  });
  put(900, 0, () => {
    box(770, 0, 10, 140, 100, 20, { left: '#8e6b55', top: '#a8826a', marks: false });
    for (const x of [790, 880]) { const [sx, sy] = P(x, 100, 8); out.push(`<circle cx="${n1(sx)}" cy="${n1(sy)}" r="9" fill="${INK}"/>`); }
    // the PVE rack: one node per restored VM, blue when booted
    for (let k = 0; k < SLOTS; k++) box(780 + k * 42, 20, 30, 36, 60, 30, { left: k < V.tenants ? PAL.blue : PAL.grey, top: k < V.tenants ? PAL.sky : '#d8dade', marks: false });
    for (let k = 0; k < V.tenants; k++) { const [sx, sy] = P(788 + k * 42, 40, 62); out.push(`<circle cx="${n1(sx - 8)}" cy="${n1(sy)}" r="3" fill="#4a8a44"/>`); }
  });
  put(900, 2, () => box(910, 6, 0, 46, 88, 64, { left: PAL.blue, top: PAL.sky, marks: false }));
  put(950, 0, () => who(860, 170, { shirt: PAL.navy, pants: PAL.slate, hair: 'cap', arm: 'wave', look: -1 }));
  flush();

  // arrows on the belts
  flowArrow([P(60, 30, 42), P(130, 30, 42)], { w: 2 });
  flowArrow([P(585, 70, 32), P(585, 200, 32)], { w: 2, dashed: true });
  flowArrow([P(560, 235, 32), P(60, 235, 32)], { w: 2, dashed: true });
  flowArrow([P(5, 200, 32), P(5, 80, 32)], { w: 2, dashed: true });
  flowArrow([P(570, 30, 42), P(630, 30, 64)], { w: 2 });
}

const PILLS = [
  ['next stop', [90, 130, 0]], ['qemu snapshot', [200, 110, 0]], ['blocks on the wire', [345, 150, 0]], ['squeeze the copies', [478, 160, 0]],
  ['[integrity fine]', [640, 120, 0]], ['[else] round again', [440, 300, 0]], ['repair it', [-40, 230, 0]], ['restore it', [740, 160, 0]],
];

function draw(seed) {
  begin(seed);
  OX = 420; OY = 400;
  machine();
  for (const [t, p] of PILLS) pill(...P(...p), t);

  // states: a lit ring on the surface the load stands on (belt, console top,
  // shelf top, rack node), queued just after that surface, so what stands on
  // it is in front of the ring and the load rides over it.
  const FOOT = {
    policy: [quad(-64, 34, -14, 74, 54), -30, 60, 90, 30], snap: [quad(130, 192, -6, 66, 40), 150, -30, 130, 250], transfer: [quad(262, 322, -6, 66, 40), 300, -60, 110, 250],
    dedupe: [quad(392, 458, -6, 66, 40), 430, -60, 110, 250], verify: [quad(522, 570, -6, 66, 40), 544, -24, 116, 250], retry: [quad(230, 470, 206, 264, 30), 330, 300, 60, 420],
    store: [quad(626, 694, -2, 62, 82), 770, 10, 110, 700], online: [quad(774, 904, 14, 86, 60), 860, 50, 94, 900],
  };
  for (const id of IDS) {
    const [pts, tx, ty, tz, key] = FOOT[id], [nx, ny] = P(tx, ty, tz);
    const ring = () => group(`data-state="${id}"`, () => lit(pts, nx + textW(NAMES[id], 15) / 2 + 2, ny - 56));
    put(key, 1, ring);
    put(990, 0, () => group(`data-state="${id}"`, () => tag2(id, tx, ty, tz)));
  }

  // the load on the belt
  // the load goes over the whole machine, so no hood hides it
  put(980, 0, () => group('id="load"', () => { const [sx, sy] = P(...SPOT[AT]); out.push(`<g transform="translate(${n1(sx)} ${n1(sy)})">`); load(LEFT[AT], V.corrupt && AT !== 'store' && AT !== 'online', 1.5); out.push('</g>'); }));

  // the side list of states, the current one filled
  const lx = 72, ly = 1040;
  _text(lx, ly, 'THE LINE', { size: 14, cls: 'cap', col: LEAD });
  IDS.forEach((id, k) => {
    const y = ly + 30 + k * 30, now = id === AT;
    out.push(`<circle cx="${lx + 8}" cy="${y - 5}" r="7" fill="${now ? RED : PAPER}" stroke="${now ? RED : INK}" stroke-width="1.1"/>`);
    _text(lx + 26, y, NAMES[id], { size: 16, col: now ? INK : LEAD });
  });

  // the gauge the guards read: what the camera saw, and the restored VMs
  const gx = 960, gy = 1130;
  _text(gx, gy - 30, 'WHAT THE GUARDS READ', { size: 14, cls: 'cap', col: LEAD });
  out.push(`<rect x="${gx}" y="${gy - 14}" width="360" height="44" rx="6" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
  out.push(`<g transform="translate(${gx + 30} ${gy + 20})">`); (V.corrupt ? badchunk : block)(0, 0, 1.6); out.push('</g>');
  _text(gx + 62, gy + 14, V.corrupt ? 'camera: a corrupt chunk' : 'camera: every chunk reads back', { size: 16, col: V.corrupt ? RED : INK });
  out.push(`<rect x="${gx}" y="${gy + 44}" width="360" height="56" rx="6" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
  for (let k = 0; k < SLOTS; k++) out.push(`<rect x="${gx + 18 + k * 40}" y="${gy + 56}" width="30" height="30" rx="3" fill="${k < V.tenants ? PAL.sky : PAPER}" stroke="${INK}" stroke-width="1"/>`);
  _text(gx + 148, gy + 78, `restored VMs: ${V.tenants} of ${SLOTS}`, { size: 16 });

  title('a flow machine', 'The Dbackup line');
  subtitle('one VM: snapshot, wire, dedupe, repository, verify, restore');
  status(NAMES[AT], `${V.corrupt ? 'a corrupt chunk in it' : 'clean so far'} · ${V.tenants} of ${SLOTS} restored`);
  footnote('Illustrative lab numbers. The guards and rules follow a Dbackup policy on a Proxmox VE host: snapshot, wire, dedupe, repository, verify, restore.');
  finish();
}

// the load's way between two stations, along the belts
function wayOf(a, b) {
  const pt = id => P(...SPOT[id]);
  if (a === 'verify' && b === 'retry') return [pt(a), P(585, 30, 40), P(585, 235, 30), pt(b)];
  if (a === 'retry') return [pt(a), P(5, 235, 30), P(5, 30, 40), pt(b)];
  if (a === 'online' || (a === 'store' && b === 'policy')) return [pt(a), P(400, -80, 160), pt(b)];
  return [pt(a), pt(b)];
}

function init(ctx) {
  const $ = id => document.getElementById(id);
  const redraw = () => { draw(22); ctx.state(AT); };
  const go = (to, change = () => {}) => {
    // the station the load leaves lets go of its ring as the load sets off
    if (!ctx.still) for (const el of document.querySelectorAll('#art [data-state].lit .on')) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'forwards' });
    walk(ctx, $('load'), wayOf(AT, to).map(p => [...at(...p), 0]), { bob: 1, then: () => { change(); AT = to; redraw(); } });
  };
  const NEXT = { policy: 'snap', snap: 'transfer', transfer: 'dedupe', dedupe: 'verify' };
  const next = () => {
    if (NEXT[AT]) { ctx.say(SAYS[NEXT[AT]]); return go(NEXT[AT]); }
    if (AT === 'verify') {
      if (!V.verified) { ctx.say('The camera saw a bad chunk. ' + SAYS.retry); return go('retry'); }
      ctx.say(SAYS.store); return go('store');
    }
    if (AT === 'retry') { ctx.say('The chunk is rewritten. Back to the policy console.'); return go('policy', () => { V.corrupt = false; }); }
    if (AT === 'store') { ctx.say('The package is shelved. Next backup window.'); return go('policy'); }
    if (AT === 'online') { ctx.say('The VM retires. The slots are free for the next restore.'); return go('policy', () => { V.tenants = 0; }); }
    ctx.say('The policy runs again at the next window.'); go('policy');
  };
  ctx.button('next stop', next);
  ctx.button('a corrupted chunk', () => {
    if (AT !== 'policy') return ctx.no('It can only come in with the job, at the policy console.');
    if (V.corrupt) return ctx.no('One corrupt chunk is in already.');
    V.corrupt = true; redraw(); ctx.say('A bit flipped on the wire. The chunk is in the job.');
  });
  ctx.button('restore it', () => {
    if (AT !== 'store') return ctx.no('A VM restores only from the repository shelf, after the check passes.');
    ctx.say(SAYS.online); return go('online', () => { V.tenants++; });
  });
  ctx.hint('Press Play all, or next stop. Add a corrupt chunk to see the repair line.');
  redraw();

  // [state, corrupt, verified, tenants]
  const STORY = [['policy', true, false, 2], ['snap', true, false, 2], ['transfer', true, false, 2], ['dedupe', true, false, 2], ['verify', true, false, 2], ['retry', true, false, 2], ['policy', false, false, 2],
    ['snap', false, false, 2], ['transfer', false, false, 2], ['dedupe', false, false, 2], ['verify', false, false, 2], ['store', false, true, 2], ['online', false, true, 3], ['policy', false, true, 0]];
  let si = -1;
  return {
    goto(id, play) {
      let j = play ? STORY.findIndex((s, k) => k > si && s[0] === id) : -1;
      if (j < 0) j = STORY.findIndex(s => s[0] === id);
      si = j;
      const set = () => { V = { corrupt: STORY[j][1], verified: STORY[j][2], tenants: STORY[j][3] }; };
      ctx.say(SAYS[id]);
      if (play && id !== AT) go(id, set);
      else { set(); AT = id; redraw(); }
    },
    tick(t) {
      const u = (t * 1.6) % 1;
      for (const g of document.querySelectorAll('#art .slats')) g.setAttribute('transform', `translate(${n1(g.dataset.dx * u)} ${n1(g.dataset.dy * u)})`);
    },
    story: STORY.map(s => s[0]),
  };
}
