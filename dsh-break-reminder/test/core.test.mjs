import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

// The client bundle is a single browser file. Load it with a stub module
// loader and a stub React so the pure state machine can be tested in Node.
function loadCore(storage) {
  const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const store = storage || new Map()
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
    removeItem: (key) => { store.delete(key) },
  }
  let definition
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { definition = def } } },
    localStorage,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Number,
    String,
    Object,
    Array,
    Set,
    console,
  }
  vm.runInNewContext(code, sandbox)
  const reactStub = {
    createElement: (...args) => ({ args }),
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useCallback: (fn) => fn,
  }
  const plugin = definition.factory((name) => {
    if (name === 'react') return reactStub
    throw new Error('unexpected require: ' + name)
  })
  assert.equal(definition.id, 'dsh-break-reminder')
  return { core: plugin.__core, plugin, localStorage, store }
}

// Wednesday 2023-11-15 10:00 local time, inside the default Mon-Fri 09:00-18:00 window.
const T0 = new Date(2023, 10, 15, 10, 0, 0).getTime()
const MIN = 60_000

test('initial state auto-starts a 45 minute work round', () => {
  const { core } = loadCore()
  const state = core.initialState(T0)
  assert.equal(state.phase, 'work')
  assert.equal(state.running, true)
  assert.equal(state.endsAt, T0 + 45 * MIN)
  assert.equal(state.pending, false)
  assert.deepEqual(state.config, core.DEFAULTS)
})

test('a finished work stage raises the pending reminder once', () => {
  const { core } = loadCore()
  const state = core.tick(core.initialState(T0), T0 + 45 * MIN)
  assert.equal(state.pending, true)
  assert.equal(state.phase, 'work')
  assert.equal(state.running, false)
  assert.equal(core.tick(state, T0 + 90 * MIN), state)
})

test('defer restarts a short work countdown and can repeat until cancel', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.tick(state, T0 + 45 * MIN)
  for (let round = 0; round < 3; round += 1) {
    const now = T0 + (45 + round * 5) * MIN
    state = core.defer(state, now)
    assert.equal(state.pending, false)
    assert.equal(state.running, true)
    assert.equal(state.endsAt, now + 5 * MIN)
    state = core.tick(state, now + 5 * MIN)
    assert.equal(state.pending, true)
  }
  // Cancel (skip the break) starts the next full work round immediately.
  state = core.skipBreak(state, T0 + 65 * MIN)
  assert.equal(state.pending, false)
  assert.equal(state.phase, 'work')
  assert.equal(state.running, true)
  assert.equal(state.endsAt, T0 + 65 * MIN + 45 * MIN)
})

test('taking a break counts down and silently rolls into the next work round', () => {
  const { core } = loadCore()
  let state = core.tick(core.initialState(T0), T0 + 45 * MIN)
  state = core.takeBreak(state, T0 + 45 * MIN)
  assert.equal(state.phase, 'break')
  assert.equal(state.endsAt, T0 + 50 * MIN)
  assert.equal(state.pending, false)
  state = core.tick(state, T0 + 50 * MIN)
  assert.equal(state.phase, 'work')
  assert.equal(state.running, true)
  assert.equal(state.endsAt, T0 + 50 * MIN + 45 * MIN)
  assert.equal(state.pending, false)
})

test('skipping a break stage starts work; skipping a work stage starts the break', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.skipPhase(state, T0 + 10 * MIN)
  assert.equal(state.phase, 'break')
  assert.equal(state.endsAt, T0 + 10 * MIN + 5 * MIN)
  state = core.skipPhase(state, T0 + 12 * MIN)
  assert.equal(state.phase, 'work')
  assert.equal(state.endsAt, T0 + 12 * MIN + 45 * MIN)
  state = core.tick(state, T0 + 57 * MIN)
  state = core.skipPhase(state, T0 + 57 * MIN)
  assert.equal(state.pending, false)
  assert.equal(state.phase, 'work')
  assert.equal(state.endsAt, T0 + 57 * MIN + 45 * MIN)
})

test('pause and resume preserve the remaining time', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.pause(state, T0 + 10 * MIN)
  assert.equal(state.running, false)
  assert.equal(state.remainingMs, 35 * MIN)
  assert.equal(core.tick(state, T0 + 40 * MIN), state)
  state = core.resume(state, T0 + 40 * MIN)
  assert.equal(state.running, true)
  assert.equal(state.endsAt, T0 + 75 * MIN)
  assert.equal(core.remainingMs(state, T0 + 40 * MIN), 35 * MIN)
})

test('stop goes idle; start begins a new work round', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.stop(state)
  assert.equal(state.phase, 'idle')
  assert.equal(state.running, false)
  assert.equal(core.tick(state, T0 + 100 * MIN), state)
  state = core.start(state, T0 + 100 * MIN)
  assert.equal(state.phase, 'work')
  assert.equal(state.endsAt, T0 + 100 * MIN + 45 * MIN)
})

test('config changes affect only the next round', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.updateConfig(state, { workMin: 30, breakMin: 10, deferMin: 2 })
  assert.equal(state.endsAt, T0 + 45 * MIN)
  assert.equal(state.totalMs, 45 * MIN)
  state = core.tick(state, T0 + 45 * MIN)
  state = core.defer(state, T0 + 45 * MIN)
  assert.equal(state.endsAt, T0 + 47 * MIN)
  state = core.tick(state, T0 + 47 * MIN)
  state = core.takeBreak(state, T0 + 47 * MIN)
  assert.equal(state.endsAt, T0 + 57 * MIN)
  state = core.tick(state, T0 + 57 * MIN)
  assert.equal(state.endsAt, T0 + 57 * MIN + 30 * MIN)
})

test('invalid config values are clamped', () => {
  const { core } = loadCore()
  const config = core.normalizeConfig({ workMin: 0, breakMin: 999, deferMin: 'x' })
  assert.equal(config.workMin, 1)
  assert.equal(config.breakMin, 120)
  assert.equal(config.deferMin, 5)
})

test('a work stage missed while the page was closed still raises the reminder', () => {
  const { core } = loadCore()
  const state = core.tick(core.initialState(T0), T0 + 90 * MIN)
  assert.equal(state.pending, true)
  assert.equal(core.remainingMs(state, T0 + 90 * MIN), 0)
})

test('a break missed while the page was closed starts the next work round at open time', () => {
  const { core } = loadCore()
  let state = core.tick(core.initialState(T0), T0 + 45 * MIN)
  state = core.takeBreak(state, T0 + 45 * MIN)
  const reopen = T0 + 5 * 60 * MIN
  state = core.tick(state, reopen)
  assert.equal(state.phase, 'work')
  assert.equal(state.endsAt, reopen + 45 * MIN)
  assert.equal(state.pending, false)
})

test('normalizeState rejects garbage and sanitizes inconsistent pending state', () => {
  const { core } = loadCore()
  const initial = core.initialState(T0)
  assert.deepEqual(core.normalizeState(null, T0), initial)
  assert.deepEqual(core.normalizeState({ version: 1, phase: 'work' }, T0).config, core.DEFAULTS)
  const sanitized = core.normalizeState({
    version: 1,
    config: core.DEFAULTS,
    phase: 'break',
    running: true,
    endsAt: T0 + 999 * MIN,
    pending: true,
  }, T0)
  assert.equal(sanitized.pending, true)
  assert.equal(sanitized.phase, 'work')
  assert.equal(sanitized.running, false)
  assert.equal(sanitized.endsAt, null)
})

test('formatTime shows minutes and seconds with ceiling', () => {
  const { core } = loadCore()
  assert.equal(core.formatTime(5 * MIN), '05:00')
  assert.equal(core.formatTime(0), '00:00')
  assert.equal(core.formatTime(61_000), '01:01')
  assert.equal(core.formatTime(150_000), '02:30')
  assert.equal(core.formatTime(120 * MIN), '120:00')
})

test('store persists state and catches up after a reload', () => {
  const storage = new Map()
  const { core, localStorage } = loadCore(storage)
  const store = core.createStore(() => T0)
  const saved = JSON.parse(localStorage.getItem('dsh-break-reminder.state.v1'))
  assert.equal(saved.phase, 'work')
  assert.equal(saved.version, 1)

  // A persisted state whose deadline passed while the page was closed.
  localStorage.setItem('dsh-break-reminder.state.v1', JSON.stringify({
    ...saved,
    endsAt: T0 - 1000,
  }))
  const reloaded = core.createStore(() => T0)
  assert.equal(reloaded.state.pending, true)
})

test('store keeps two tabs in sync through sync()', () => {
  const storage = new Map()
  const { core, localStorage } = loadCore(storage)
  const first = core.createStore(() => T0)
  const second = core.createStore(() => T0)
  let firstNotified = 0
  let secondNotified = 0
  first.subscribe(() => { firstNotified += 1 })
  second.subscribe(() => { secondNotified += 1 })
  first.dispatch((state) => core.stop(state))
  const saved = localStorage.getItem('dsh-break-reminder.state.v1')
  second.sync({ key: 'dsh-break-reminder.state.v1', newValue: saved })
  assert.equal(second.state.phase, 'idle')
  assert.equal(firstNotified, 1)
  assert.equal(secondNotified, 1)
})

test('a stale tab adopts a newer stored revision instead of overwriting it', () => {
  const storage = new Map()
  const { core, localStorage } = loadCore(storage)
  const first = core.createStore(() => T0)
  const second = core.createStore(() => T0)
  first.dispatch((state) => core.stop(state))
  // `second` has not seen the storage event; its action must not clobber the
  // newer state written by `first`.
  second.dispatch((state) => core.updateConfig(state, { workMin: 10 }))
  assert.equal(second.state.phase, 'idle')
  const saved = JSON.parse(localStorage.getItem('dsh-break-reminder.state.v1'))
  assert.equal(saved.phase, 'idle')
  assert.equal(saved.config.workMin, 45)
  assert.ok(saved.rev > 0)
})

test('widget position round-trips through localStorage', () => {
  const storage = new Map()
  const { core } = loadCore(storage)
  assert.equal(core.loadPosition(), null)
  core.savePosition({ left: 120.5, top: 340 })
  assert.deepEqual({ ...core.loadPosition() }, { left: 120.5, top: 340 })
  core.savePosition(null)
  assert.equal(core.loadPosition(), null)
})

test('default schedule is Mon-Fri 09:00-18:00 local time', () => {
  const { core } = loadCore()
  const schedule = core.normalizeSchedule(null)
  assert.equal(schedule.startMin, 540)
  assert.equal(schedule.endMin, 1080)
  assert.deepEqual([...schedule.days], [1, 2, 3, 4, 5])
  assert.equal(core.scheduleKey(new Date(2023, 10, 15, 10, 0).getTime(), schedule), '2023-11-15')
  assert.equal(core.scheduleKey(new Date(2023, 10, 15, 8, 59).getTime(), schedule), null)
  assert.equal(core.scheduleKey(new Date(2023, 10, 15, 18, 0).getTime(), schedule), null)
  // Saturday 2023-11-18.
  assert.equal(core.scheduleKey(new Date(2023, 10, 18, 10, 0).getTime(), schedule), null)
})

test('outside working hours the timer resets to idle and hides pending reminders', () => {
  const { core } = loadCore()
  // Start at 17:00, work ends at 17:45 (pending), 18:00 leaves the window.
  const late = new Date(2023, 10, 15, 17, 0, 0).getTime()
  let state = core.initialState(late)
  state = core.tick(state, late + 45 * MIN)
  assert.equal(state.pending, true)
  const evening = new Date(2023, 10, 15, 18, 0, 0).getTime()
  state = core.tick(state, evening)
  assert.equal(state.phase, 'idle')
  assert.equal(state.pending, false)
  assert.equal(state.scheduleKey, null)
  assert.equal(state.running, false)
})

test('entering working hours auto-starts a fresh round; a manual stop stays stopped that day', () => {
  const { core } = loadCore()
  const evening = new Date(2023, 10, 15, 20, 0, 0).getTime()
  let state = core.initialState(evening)
  assert.equal(state.phase, 'idle')
  assert.equal(state.scheduleKey, null)
  const nextMorning = new Date(2023, 10, 16, 9, 0, 0).getTime()
  state = core.tick(state, nextMorning)
  assert.equal(state.phase, 'work')
  assert.equal(state.running, true)
  assert.equal(state.endsAt, nextMorning + 45 * MIN)
  assert.equal(state.scheduleKey, '2023-11-16')

  state = core.stop(state)
  assert.equal(state.phase, 'idle')
  assert.equal(core.tick(state, nextMorning + 60 * MIN), state)
  // The next workday starts again automatically.
  const dayAfter = new Date(2023, 10, 17, 9, 30, 0).getTime()
  const next = core.tick(state, dayAfter)
  assert.equal(next.phase, 'work')
  assert.equal(next.endsAt, dayAfter + 45 * MIN)
})

test('a work stage missed in a previous workday does not raise a stale reminder', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.tick(state, T0 + 30 * MIN)
  assert.equal(state.running, true)
  const nextDay = new Date(2023, 10, 16, 10, 0, 0).getTime()
  state = core.tick(state, nextDay)
  assert.equal(state.phase, 'work')
  assert.equal(state.pending, false)
  assert.equal(state.endsAt, nextDay + 45 * MIN)
  assert.equal(state.scheduleKey, '2023-11-16')
})

test('schedule can be edited and invalid windows fall back to the default', () => {
  const { core } = loadCore()
  let state = core.initialState(T0)
  state = core.updateSchedule(state, { startMin: 8 * 60, endMin: 17 * 60, days: [1, 3, 5] })
  assert.equal(state.schedule.startMin, 480)
  assert.equal(state.schedule.endMin, 1020)
  assert.deepEqual([...state.schedule.days], [1, 3, 5])
  // End before start is rejected by normalizing back to 09:00-18:00.
  const broken = core.normalizeSchedule({ startMin: 1000, endMin: 600, days: [1, 2] })
  assert.equal(broken.startMin, 540)
  assert.equal(broken.endMin, 1080)
  assert.deepEqual([...broken.days], [1, 2])
})
