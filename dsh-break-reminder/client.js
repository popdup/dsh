// Client half of dsh-break-reminder: a pomodoro-style work / break cycle for
// the DSH Web UI. A floating capsule lives in `shell.overlay` at the bottom
// right (whale-widget card styling); when a work stage finishes, a cartoon
// bomb flies to the middle of the page, explodes, and a modal card asks the
// user to rest, defer five minutes, or skip the break.
//
// State is wall-clock based and persisted to localStorage so refreshes keep
// counting, and a pending reminder is caught up after reload. Multiple tabs
// stay in sync through `storage` events.

window.__ModuleLoader__.load({
  id: 'dsh-break-reminder',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef, useCallback } = React
    const h = React.createElement

    const NS = 'break-reminder'
    const STORAGE_KEY = 'dsh-break-reminder.state.v1'
    const POSITION_KEY = 'dsh-break-reminder.position.v1'
    const STATE_VERSION = 1
    const DEFAULTS = { workMin: 45, breakMin: 5, deferMin: 5 }
    const LIMITS = { workMin: [1, 180], breakMin: [1, 120], deferMin: [1, 60] }
    const SCHEDULE_DEFAULTS = { startMin: 9 * 60, endMin: 18 * 60, days: [1, 2, 3, 4, 5] }
    const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
    const MINUTE = 60 * 1000
    // Whale-girl avatar taken from the dsh-whale-widget package assets
    // (DSniang1.png, resized to WebP and inlined so the bundle is self-contained).
    const WHALE_GIRL = 'data:image/webp;base64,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'

    // ---- copy ------------------------------------------------------------

    const ZH = {
      title: '休息提醒',
      work: '工作中',
      break: '休息中',
      idle: '待机',
      pending: '该休息了',
      pause: '暂停',
      resume: '继续',
      skipPhase: '跳过阶段',
      skipWork: '跳过工作',
      skipBreakStage: '跳过休息',
      stop: '停止',
      start: '开始',
      breakEnded: '休息结束，继续工作',
      close: '收起',
      settings: '时长设置',
      workMin: '工作',
      breakMin: '休息',
      deferMin: '推后',
      minutesUnit: '分钟',
      nextRound: '时长修改从下一轮开始生效',
      takeBreak: '去休息（{n} 分钟）',
      defer: '推后 {n} 分钟',
      skipBreak: '跳过休息，继续工作',
      reminderKicker: '工作到点了',
      reminderTitle: '该起来活动一下了',
      reminderBody: '站起来走走、远眺窗外、喝口水，让眼睛和身体休息一下。',
      capsuleAria: '休息提醒：{phase}，剩余 {time}。点击展开面板',
      dragHint: '拖动可移动位置',
      reminderDialog: '休息提醒',
      bombAria: '炸弹飞向屏幕中央并爆炸',
      pauseAria: '暂停计时',
      resumeAria: '继续计时',
      skipWorkAria: '跳过工作阶段，直接开始休息',
      skipBreakPhaseAria: '跳过休息阶段，开始下一轮工作',
      stopAria: '停止计时，回到待机',
      startAria: '开始工作计时',
      progressAria: '当前阶段进度',
      boom: 'BOOM!',
      schedule: '工作时间',
      scheduleNote: '只在选中的工作日和上下班时间内显示与计时，其余时间自动隐藏',
      scheduleStart: '上班',
      scheduleEnd: '下班',
      scheduleInvalid: '下班时间需晚于上班时间',
      wd0: '日',
      wd1: '一',
      wd2: '二',
      wd3: '三',
      wd4: '四',
      wd5: '五',
      wd6: '六',
    }

    const EN = {
      title: 'Break reminder',
      work: 'Working',
      break: 'On break',
      idle: 'Idle',
      pending: 'Time to rest',
      pause: 'Pause',
      resume: 'Resume',
      skipPhase: 'Skip stage',
      skipWork: 'Skip work',
      skipBreakStage: 'Skip break',
      stop: 'Stop',
      start: 'Start',
      breakEnded: 'Break over, back to work',
      close: 'Collapse',
      settings: 'Durations',
      workMin: 'Work',
      breakMin: 'Break',
      deferMin: 'Defer',
      minutesUnit: 'min',
      nextRound: 'Changes apply from the next round',
      takeBreak: 'Take a break ({n} min)',
      defer: 'Defer {n} min',
      skipBreak: 'Skip the break and keep working',
      reminderKicker: 'Work time is up',
      reminderTitle: 'Time to get up and move',
      reminderBody: 'Stand up, look out a window, drink some water, and give your eyes and body a rest.',
      capsuleAria: 'Break reminder: {phase}, {time} remaining. Click to open the panel',
      dragHint: 'Drag to move',
      reminderDialog: 'Break reminder',
      bombAria: 'A bomb flies to the center of the screen and explodes',
      pauseAria: 'Pause the timer',
      resumeAria: 'Resume the timer',
      skipWorkAria: 'Skip the work stage and start the break',
      skipBreakPhaseAria: 'Skip the break stage and start the next work round',
      stopAria: 'Stop the timer and return to idle',
      startAria: 'Start the work timer',
      progressAria: 'Progress of the current stage',
      boom: 'BOOM!',
      schedule: 'Work schedule',
      scheduleNote: 'Shown and counting only on the selected weekdays between start and end; hidden otherwise',
      scheduleStart: 'Start',
      scheduleEnd: 'End',
      scheduleInvalid: 'End must be later than start',
      wd0: 'Su',
      wd1: 'Mo',
      wd2: 'Tu',
      wd3: 'We',
      wd4: 'Th',
      wd5: 'Fr',
      wd6: 'Sa',
    }

    // ---- pure state machine ----------------------------------------------
    // State is plain JSON:
    //   { version, config: { workMin, breakMin, deferMin },
    //     phase: 'work' | 'break' | 'idle', running, endsAt, remainingMs,
    //     totalMs, pending }
    // `pending` means a work stage just finished and the bomb reminder is on
    // screen; nothing advances until the user picks an action.

    function normalizeConfig(input) {
      const source = input && typeof input === 'object' ? input : {}
      const config = {}
      for (const key of Object.keys(DEFAULTS)) {
        const [min, max] = LIMITS[key]
        const raw = source[key] === undefined ? DEFAULTS[key] : source[key]
        const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw, 10)
        const value = Number.isFinite(parsed) ? parsed : DEFAULTS[key]
        config[key] = Math.min(max, Math.max(min, Math.round(value)))
      }
      return config
    }

    function minutesOf(config, key) {
      return config[key] * MINUTE
    }

    function normalizeSchedule(input) {
      const source = input && typeof input === 'object' ? input : {}
      let startMin = Number.isFinite(source.startMin) ? Math.round(source.startMin) : SCHEDULE_DEFAULTS.startMin
      let endMin = Number.isFinite(source.endMin) ? Math.round(source.endMin) : SCHEDULE_DEFAULTS.endMin
      startMin = Math.min(1439, Math.max(0, startMin))
      endMin = Math.min(1439, Math.max(0, endMin))
      if (startMin >= endMin) {
        startMin = SCHEDULE_DEFAULTS.startMin
        endMin = SCHEDULE_DEFAULTS.endMin
      }
      let days = Array.isArray(source.days)
        ? source.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
        : SCHEDULE_DEFAULTS.days.slice()
      days = Array.from(new Set(days)).sort((a, b) => a - b)
      return { startMin, endMin, days }
    }

    function localDateKey(date) {
      return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
    }

    // Returns the local workday key (YYYY-MM-DD) while inside the configured
    // weekday and time window, otherwise null (outside working hours).
    function scheduleKey(now, schedule) {
      const date = new Date(now)
      if (!schedule.days.includes(date.getDay())) return null
      const minutes = date.getHours() * 60 + date.getMinutes()
      if (minutes < schedule.startMin || minutes >= schedule.endMin) return null
      return localDateKey(date)
    }

    function beginWork(state, now, key) {
      const totalMs = minutesOf(state.config, 'workMin')
      return {
        ...state,
        phase: 'work',
        running: true,
        endsAt: now + totalMs,
        remainingMs: 0,
        totalMs,
        pending: false,
        scheduleKey: key,
      }
    }

    function idleOffHours(state) {
      return {
        ...state,
        phase: 'idle',
        running: false,
        endsAt: null,
        remainingMs: 0,
        totalMs: 0,
        pending: false,
        scheduleKey: null,
      }
    }

    function initialState(now) {
      const config = normalizeConfig(null)
      const schedule = normalizeSchedule(null)
      const base = {
        version: STATE_VERSION,
        rev: 0,
        config,
        schedule,
        scheduleKey: null,
        phase: 'idle',
        running: false,
        endsAt: null,
        remainingMs: 0,
        totalMs: 0,
        pending: false,
      }
      const key = scheduleKey(now, schedule)
      return key == null ? base : beginWork(base, now, key)
    }

    // Advance wall-clock transitions. A finished break rolls silently into
    // the next work round; when that happens late (page was closed), the new
    // round starts at `now` instead of retroactively. A finished work stage
    // raises the pending reminder no matter how late it is noticed.
    function tick(state, now) {
      const key = scheduleKey(now, state.schedule)
      if (key == null) {
        if (state.phase === 'idle' && !state.pending && state.scheduleKey == null) return state
        return idleOffHours(state)
      }
      // First tick of a workday, or the configured hours changed so the timer
      // was reset: start a fresh round. The schedule key keeps a manual stop
      // for the same workday from auto-restarting.
      if (state.scheduleKey !== key) return beginWork(state, now, key)
      if (!state || !state.running || state.endsAt == null) return state
      if (now < state.endsAt) return state
      if (state.phase === 'work') {
        return { ...state, running: false, endsAt: null, remainingMs: 0, pending: true }
      }
      if (state.phase === 'break') {
        const totalMs = minutesOf(state.config, 'workMin')
        return { ...state, phase: 'work', running: true, endsAt: now + totalMs, remainingMs: 0, totalMs, pending: false }
      }
      return state
    }

    function start(state, now) {
      if (state.phase !== 'idle') return state
      const key = scheduleKey(now, state.schedule)
      if (key == null) return state
      return beginWork(state, now, key)
    }

    function pause(state, now) {
      if (!state.running || state.endsAt == null || state.pending) return state
      const remainingMs = Math.max(0, state.endsAt - now)
      return { ...state, running: false, endsAt: null, remainingMs }
    }

    function resume(state, now) {
      if (state.running || state.pending || state.phase === 'idle' || state.remainingMs <= 0) return state
      return { ...state, running: true, endsAt: now + state.remainingMs, remainingMs: 0 }
    }

    function stop(state) {
      if (state.phase === 'idle') return state
      return { ...state, phase: 'idle', running: false, endsAt: null, remainingMs: 0, totalMs: 0, pending: false }
    }

    // Work finished on screen: "Defer 5 minutes" restarts a short work stage.
    function defer(state, now) {
      if (!state.pending) return state
      const totalMs = minutesOf(state.config, 'deferMin')
      return { ...state, phase: 'work', running: true, endsAt: now + totalMs, remainingMs: 0, totalMs, pending: false }
    }

    // "Take a break" starts the break countdown.
    function takeBreak(state, now) {
      if (!state.pending) return state
      const totalMs = minutesOf(state.config, 'breakMin')
      return { ...state, phase: 'break', running: true, endsAt: now + totalMs, remainingMs: 0, totalMs, pending: false }
    }

    // "Skip the break" (the cancel action) starts the next work round now.
    function skipBreak(state, now) {
      if (!state.pending && state.phase !== 'break') return state
      const totalMs = minutesOf(state.config, 'workMin')
      return { ...state, phase: 'work', running: true, endsAt: now + totalMs, remainingMs: 0, totalMs, pending: false }
    }

    // Panel "Skip stage": work -> break, break -> next work; pending -> next work.
    function skipPhase(state, now) {
      if (state.pending) return skipBreak(state, now)
      if (state.phase === 'idle') return state
      const next = state.phase === 'work' ? 'break' : 'work'
      const totalMs = minutesOf(state.config, next === 'work' ? 'workMin' : 'breakMin')
      return { ...state, phase: next, running: true, endsAt: now + totalMs, remainingMs: 0, totalMs, pending: false }
    }

    // Changing a duration never touches the stage in flight.
    function updateConfig(state, patch) {
      if (!patch || typeof patch !== 'object') return state
      const config = normalizeConfig({ ...state.config, ...patch })
      const same = Object.keys(DEFAULTS).every((key) => config[key] === state.config[key])
      if (same) return state
      return { ...state, config }
    }

    function updateSchedule(state, patch) {
      if (!patch || typeof patch !== 'object') return state
      const schedule = normalizeSchedule({ ...state.schedule, ...patch })
      const same = schedule.startMin === state.schedule.startMin
        && schedule.endMin === state.schedule.endMin
        && schedule.days.length === state.schedule.days.length
        && schedule.days.every((day, index) => day === state.schedule.days[index])
      if (same) return state
      return { ...state, schedule }
    }

    function remainingMs(state, now) {
      if (state.phase === 'idle' || state.pending) return 0
      if (state.running && state.endsAt != null) return Math.max(0, state.endsAt - now)
      return Math.max(0, state.remainingMs)
    }

    function progressOf(state, now) {
      if (state.phase === 'idle' || state.pending || state.totalMs <= 0) return 0
      const remain = remainingMs(state, now)
      return Math.min(1, Math.max(0, 1 - remain / state.totalMs))
    }

    function normalizeState(raw, now) {
      if (!raw || typeof raw !== 'object' || raw.version !== STATE_VERSION) return initialState(now)
      const config = normalizeConfig(raw.config)
      const phase = raw.phase === 'work' || raw.phase === 'break' || raw.phase === 'idle' ? raw.phase : 'idle'
      let state = {
        version: STATE_VERSION,
        rev: Number.isFinite(raw.rev) ? raw.rev : 0,
        config,
        schedule: normalizeSchedule(raw.schedule),
        scheduleKey: typeof raw.scheduleKey === 'string' ? raw.scheduleKey : null,
        phase,
        running: raw.running === true,
        endsAt: Number.isFinite(raw.endsAt) ? raw.endsAt : null,
        remainingMs: Number.isFinite(raw.remainingMs) && raw.remainingMs > 0 ? raw.remainingMs : 0,
        totalMs: Number.isFinite(raw.totalMs) && raw.totalMs > 0 ? raw.totalMs : 0,
        pending: raw.pending === true,
      }
      if (state.pending) state = { ...state, phase: 'work', running: false, endsAt: null, remainingMs: 0, totalMs: minutesOf(config, 'workMin') }
      if (state.phase === 'idle') state = { ...state, running: false, endsAt: null, remainingMs: 0, totalMs: 0, pending: false }
      if (state.running && state.endsAt == null) state = { ...state, running: false }
      if (!state.running && !state.pending && state.phase !== 'idle' && state.remainingMs <= 0) {
        state = { ...state, remainingMs: state.totalMs > 0 ? state.totalMs : minutesOf(config, state.phase === 'work' ? 'workMin' : 'breakMin') }
      }
      return state
    }

    function formatTime(ms) {
      const total = Math.max(0, Math.ceil(ms / 1000))
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0')
    }

    function loadPosition() {
      try {
        const raw = JSON.parse(localStorage.getItem(POSITION_KEY))
        if (raw && Number.isFinite(raw.left) && Number.isFinite(raw.top)) {
          return { left: raw.left, top: raw.top }
        }
      } catch { /* fall back to the default corner */ }
      return null
    }

    function savePosition(position) {
      try {
        if (position) localStorage.setItem(POSITION_KEY, JSON.stringify(position))
        else localStorage.removeItem(POSITION_KEY)
      } catch { /* storage unavailable: position lasts for this page load */ }
    }

    // ---- store ------------------------------------------------------------

    function createStore(nowFn) {
      const now = typeof nowFn === 'function' ? nowFn : Date.now
      let state
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        state = raw == null ? initialState(now()) : normalizeState(JSON.parse(raw), now())
      } catch {
        state = initialState(now())
      }
      let serialized = null
      const listeners = new Set()

      function write() {
        try {
          const next = JSON.stringify(state)
          if (next !== serialized) {
            localStorage.setItem(STORAGE_KEY, next)
            serialized = next
          }
        } catch { /* storage unavailable: keep an in-memory timer */ }
      }

      function publish() {
        for (const listener of Array.from(listeners)) {
          try { listener() } catch { /* keep other listeners alive */ }
        }
      }

      function commit(next) {
        // Another tab may have written since our last read. Adopt its state
        // instead of overwriting it, then let the next tick/action rebuild.
        try {
          const stored = localStorage.getItem(STORAGE_KEY)
          if (stored != null && stored !== serialized) {
            const remote = normalizeState(JSON.parse(stored), now())
            if (remote.rev > state.rev) {
              state = tick(remote, now())
              serialized = stored
              publish()
              return
            }
          }
        } catch { /* fall through to a normal local write */ }
        if (!next || next === state) return
        state = { ...next, rev: state.rev + 1 }
        write()
        publish()
      }

      write()
      commit(tick(state, now()))

      return {
        get state() { return state },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        refresh() {
          commit(tick(state, now()))
        },
        dispatch(action) {
          commit(action(state, now()))
        },
        sync(event) {
          if (!event || event.key !== STORAGE_KEY) return
          let next
          if (event.newValue == null) {
            next = initialState(now())
          } else {
            try { next = normalizeState(JSON.parse(event.newValue), now()) } catch { return }
          }
          next = tick(next, now())
          if (JSON.stringify(next) === JSON.stringify(state)) return
          state = next
          serialized = event.newValue
          publish()
        },
      }
    }

    // ---- hooks ------------------------------------------------------------

    function useNow() {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 250)
        setNow(Date.now())
        return () => clearInterval(id)
      }, [])
      return now
    }

    function usePrefersReducedMotion() {
      const query = '(prefers-reduced-motion: reduce)'
      const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
      const [reduced, setReduced] = useState(read)
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
        const mql = window.matchMedia(query)
        const onChange = () => setReduced(mql.matches)
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onChange)
          return () => mql.removeEventListener('change', onChange)
        }
        if (typeof mql.addListener === 'function') {
          mql.addListener(onChange)
          return () => mql.removeListener(onChange)
        }
        return undefined
      }, [])
      return reduced
    }

    // ---- artwork ----------------------------------------------------------

    function BombGlyph({ size }) {
      const px = size || 18
      return h('svg', { width: px, height: px, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block', flex: 'none' } },
        h('circle', { cx: 10.5, cy: 14, r: 7.2, fill: '#203170' }),
        h('rect', { x: 12.6, y: 7.4, width: 3.6, height: 4.6, rx: 1, fill: '#203170', transform: 'rotate(35 14.4 9.7)' }),
        h('path', { d: 'M16.6 6.4c1.1-.9 2.3-.8 3.2.2', stroke: '#E7A03C', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round' }),
        h('circle', { cx: 20.6, cy: 6, r: 2.1, fill: '#F7612C' }),
      )
    }

    function BigBomb() {
      return h('svg', { viewBox: '0 0 64 64', width: 72, height: 72, 'aria-hidden': true, style: { display: 'block', width: '100%', height: '100%' } },
        h('circle', { cx: 29, cy: 38, r: 18, fill: '#203170' }),
        h('rect', { x: 35, y: 18, width: 10, height: 11, rx: 3, fill: '#203170', transform: 'rotate(38 40 23)' }),
        h('path', { d: 'M45 16c3-3 7-3 10 0', stroke: '#E7A03C', strokeWidth: 3.5, fill: 'none', strokeLinecap: 'round' }),
        h('circle', { cx: 55, cy: 14, r: 5, fill: '#F7612C' }),
        h('circle', { cx: 53.5, cy: 12.5, r: 2, fill: '#F7C948' }),
        h('ellipse', { cx: 22, cy: 30, rx: 5, ry: 3.4, fill: '#fff', opacity: 0.25, transform: 'rotate(-30 22 30)' }),
      )
    }

    function radial(angle, distance) {
      return { dx: Math.cos(angle) * distance, dy: Math.sin(angle) * distance }
    }

    // Big soft fireballs thrown out of the blast.
    const FLAMES = Array.from({ length: 14 }, (_, index) => {
      const angle = (index / 14) * Math.PI * 2 + (index % 3) * 0.16
      const distance = 70 + (index % 5) * 34
      return {
        ...radial(angle, distance),
        size: 70 + (index % 4) * 34,
        delay: (index % 4) * 18,
        color: index % 3 === 0 ? '255,236,150' : index % 3 === 1 ? '255,170,40' : '255,96,32',
      }
    })

    const SPARKS = Array.from({ length: 34 }, (_, index) => {
      const angle = (index / 34) * Math.PI * 2 + (index % 5) * 0.09
      const distance = 96 + (index % 7) * 30
      return {
        ...radial(angle, distance),
        size: 6 + (index % 4) * 3,
        color: index % 4 === 0 ? '#FFE066' : index % 4 === 1 ? '#FF9D2E' : index % 4 === 2 ? '#F7511B' : '#203170',
        delay: (index % 6) * 12,
      }
    })

    const SHARDS = Array.from({ length: 18 }, (_, index) => {
      const angle = (index / 18) * Math.PI * 2 + (index % 4) * 0.2
      const distance = 120 + (index % 6) * 34
      return {
        ...radial(angle, distance),
        size: 9 + (index % 3) * 4,
        color: index % 3 === 0 ? '#203170' : index % 3 === 1 ? '#FF9D2E' : '#F7511B',
        spin: 240 + (index % 5) * 140,
        delay: (index % 5) * 16,
      }
    })

    const SMOKES = Array.from({ length: 10 }, (_, index) => {
      const angle = (index / 10) * Math.PI * 2 + (index % 2) * 0.3
      const distance = 60 + (index % 4) * 40
      return {
        ...radial(angle, distance),
        size: 110 + (index % 4) * 46,
        delay: (index % 4) * 30,
      }
    })

    function Blast({ t }) {
      return h('div', { className: 'dbr-blast', 'aria-hidden': true },
        h('div', { className: 'dbr-vignette' }),
        h('div', { className: 'dbr-flash' }),
        h('div', { className: 'dbr-fireball' }),
        h('div', { className: 'dbr-core' }),
        FLAMES.map((flame, index) => h('span', {
          key: 'f' + index,
          className: 'dbr-flame',
          style: {
            '--dx': flame.dx + 'px',
            '--dy': flame.dy + 'px',
            '--s': flame.size + 'px',
            '--d': flame.delay + 'ms',
            '--c': flame.color,
          },
        })),
        h('div', { className: 'dbr-ring' }),
        h('div', { className: 'dbr-ring dbr-ring-2' }),
        h('div', { className: 'dbr-ring dbr-ring-3' }),
        h('div', { className: 'dbr-ring dbr-ring-4' }),
        SMOKES.map((smoke, index) => h('span', {
          key: 's' + index,
          className: 'dbr-smoke',
          style: {
            '--dx': smoke.dx + 'px',
            '--dy': smoke.dy + 'px',
            '--s': smoke.size + 'px',
            '--d': smoke.delay + 'ms',
          },
        })),
        SPARKS.map((spark, index) => h('span', {
          key: 'k' + index,
          className: 'dbr-spark',
          style: {
            '--dx': spark.dx + 'px',
            '--dy': spark.dy + 'px',
            '--s': spark.size + 'px',
            '--c': spark.color,
            '--d': spark.delay + 'ms',
          },
        })),
        SHARDS.map((shard, index) => h('span', {
          key: 'h' + index,
          className: 'dbr-shard',
          style: {
            '--dx': shard.dx + 'px',
            '--dy': shard.dy + 'px',
            '--s': shard.size + 'px',
            '--c': shard.color,
            '--r': shard.spin + 'deg',
            '--d': shard.delay + 'ms',
          },
        })),
        h('div', { className: 'dbr-boom-text' }, t('boom')),
      )
    }

    // ---- components --------------------------------------------------------

    function ConfigField({ label, value, min, max, unit, onCommit }) {
      const [text, setText] = useState(String(value))
      const focused = useRef(false)
      const cancelled = useRef(false)
      useEffect(() => {
        if (!focused.current) setText(String(value))
      }, [value])
      const commit = () => {
        if (cancelled.current) {
          cancelled.current = false
          setText(String(value))
          return
        }
        const parsed = Number.parseInt(text, 10)
        const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value
        setText(String(next))
        if (next !== value) onCommit(next)
      }
      return h('label', { className: 'dbr-field' },
        h('span', { className: 'dbr-field-label' }, label),
        h('span', { className: 'dbr-field-input' },
          h('input', {
            className: 'dbr-input',
            type: 'number',
            min,
            max,
            step: 1,
            inputMode: 'numeric',
            value: text,
            title: min + '–' + max + ' ' + unit,
            onChange: (event) => setText(event.target.value),
            onFocus: () => { focused.current = true; cancelled.current = false },
            onBlur: () => { focused.current = false; commit() },
            onKeyDown: (event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                event.stopPropagation()
                cancelled.current = true
                setText(String(value))
                focused.current = false
                event.currentTarget.blur()
              }
            },
          }),
          h('span', { className: 'dbr-unit' }, unit),
        ),
      )
    }

    function minutesToTime(min) {
      return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0')
    }

    function timeToMinutes(text) {
      const match = /^(\d{1,2}):(\d{2})$/.exec(String(text))
      if (!match) return null
      const hours = Number(match[1])
      const minutes = Number(match[2])
      if (hours > 23 || minutes > 59) return null
      return hours * 60 + minutes
    }

    function ScheduleTimeField({ label, valueMin, onCommit }) {
      const [text, setText] = useState(() => minutesToTime(valueMin))
      const focused = useRef(false)
      const cancelled = useRef(false)
      useEffect(() => {
        if (!focused.current) setText(minutesToTime(valueMin))
      }, [valueMin])
      const commit = () => {
        if (cancelled.current) {
          cancelled.current = false
          setText(minutesToTime(valueMin))
          return
        }
        const parsed = timeToMinutes(text)
        if (parsed == null || parsed === valueMin) {
          setText(minutesToTime(valueMin))
          return
        }
        const accepted = onCommit(parsed)
        setText(minutesToTime(accepted ? parsed : valueMin))
      }
      return h('label', { className: 'dbr-field dbr-time-field' },
        h('span', { className: 'dbr-field-label' }, label),
        h('input', {
          className: 'dbr-input',
          type: 'time',
          value: text,
          'aria-label': label,
          onChange: (event) => setText(event.target.value),
          onFocus: () => { focused.current = true; cancelled.current = false },
          onBlur: () => { focused.current = false; commit() },
          onKeyDown: (event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              event.stopPropagation()
              cancelled.current = true
              setText(minutesToTime(valueMin))
              focused.current = false
              event.currentTarget.blur()
            }
          },
        }),
      )
    }

    function PhasePanel({ t, state, remain, progress, style, onClose, onStart, onPause, onResume, onSkipPhase, onStop, onConfig, onSchedule }) {
      const { config, schedule, phase, running } = state
      const [scheduleError, setScheduleError] = useState('')
      const phaseLabel = t(phase === 'work' ? 'work' : phase === 'break' ? 'break' : 'idle')
      const breakAccent = phase === 'break'
      const skipTitle = phase === 'work' ? t('skipWorkAria') : t('skipBreakPhaseAria')
      return h('div', {
        className: 'dbr-panel',
        id: 'dbr-panel',
        role: 'dialog',
        'aria-label': t('title'),
        style: style || undefined,
        onKeyDown: (event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } },
      },
        h('div', { className: 'dbr-panel-head' },
          h('span', { className: 'dbr-panel-title' }, t('title')),
          h('button', {
            type: 'button',
            className: 'dbr-icon-btn',
            onClick: onClose,
            'aria-label': t('close'),
            title: t('close'),
          }, '×'),
        ),
        h('div', { className: 'dbr-time' }, formatTime(remain)),
        h('div', { className: 'dbr-status' },
          h('span', { className: 'dbr-dot' + (breakAccent ? ' dbr-dot-break' : '') }),
          h('span', null, phaseLabel),
        ),
        h('div', {
          className: 'dbr-progress' + (breakAccent ? ' dbr-progress-break' : ''),
          role: 'progressbar',
          'aria-label': t('progressAria'),
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'aria-valuenow': Math.round(progress * 100),
        }, h('i', { style: { width: Math.round(progress * 100) + '%' } })),
        phase === 'idle'
          ? h('div', { className: 'dbr-actions' },
              h('button', { type: 'button', className: 'dbr-btn dbr-btn-primary', onClick: onStart, 'aria-label': t('startAria') }, t('start')),
            )
          : h('div', { className: 'dbr-actions' },
              h('button', {
                type: 'button',
                className: 'dbr-btn',
                onClick: running ? onPause : onResume,
                'aria-label': running ? t('pauseAria') : t('resumeAria'),
              }, running ? t('pause') : t('resume')),
              h('button', {
                type: 'button',
                className: 'dbr-btn',
                onClick: onSkipPhase,
                'aria-label': skipTitle,
                title: skipTitle,
              }, phase === 'work' ? t('skipWork') : t('skipBreakStage')),
              h('button', {
                type: 'button',
                className: 'dbr-btn',
                onClick: onStop,
                'aria-label': t('stopAria'),
              }, t('stop')),
            ),
        h('div', { className: 'dbr-section-title' }, t('settings')),
        h(ConfigField, { label: t('workMin'), value: config.workMin, min: LIMITS.workMin[0], max: LIMITS.workMin[1], unit: t('minutesUnit'), onCommit: (value) => onConfig({ workMin: value }) }),
        h(ConfigField, { label: t('breakMin'), value: config.breakMin, min: LIMITS.breakMin[0], max: LIMITS.breakMin[1], unit: t('minutesUnit'), onCommit: (value) => onConfig({ breakMin: value }) }),
        h(ConfigField, { label: t('deferMin'), value: config.deferMin, min: LIMITS.deferMin[0], max: LIMITS.deferMin[1], unit: t('minutesUnit'), onCommit: (value) => onConfig({ deferMin: value }) }),
        h('div', { className: 'dbr-note' }, t('nextRound')),
        h('div', { className: 'dbr-section-title' }, t('schedule')),
        h('div', { className: 'dbr-schedule-row' },
          h(ScheduleTimeField, {
            label: t('scheduleStart'),
            valueMin: schedule.startMin,
            onCommit: (value) => {
              if (value >= schedule.endMin) { setScheduleError(t('scheduleInvalid')); return false }
              setScheduleError('')
              onSchedule({ startMin: value })
              return true
            },
          }),
          h(ScheduleTimeField, {
            label: t('scheduleEnd'),
            valueMin: schedule.endMin,
            onCommit: (value) => {
              if (value <= schedule.startMin) { setScheduleError(t('scheduleInvalid')); return false }
              setScheduleError('')
              onSchedule({ endMin: value })
              return true
            },
          }),
        ),
        h('div', { className: 'dbr-days', role: 'group', 'aria-label': t('schedule') },
          WEEKDAY_ORDER.map((day) => {
            const on = schedule.days.includes(day)
            return h('button', {
              key: day,
              type: 'button',
              className: 'dbr-day' + (on ? ' dbr-day-on' : ''),
              'aria-pressed': on,
              'aria-label': t('wd' + day),
              onClick: () => {
                setScheduleError('')
                onSchedule({ days: on ? schedule.days.filter((item) => item !== day) : schedule.days.concat(day) })
              },
            }, t('wd' + day))
          }),
        ),
        scheduleError
          ? h('div', { className: 'dbr-warn', role: 'alert' }, scheduleError)
          : h('div', { className: 'dbr-note' }, t('scheduleNote')),
      )
    }

    function ReminderOverlay({ t, config, onTakeBreak, onDefer, onSkip }) {
      const reduced = usePrefersReducedMotion()
      const [stage, setStage] = useState(() => (reduced ? 'card' : 'fly'))
      const cardRef = useRef(null)
      const modalRef = useRef(null)
      const reducedAtMount = useRef(reduced)
      const timersRef = useRef(null)

      useEffect(() => {
        if (reducedAtMount.current) return undefined
        const boomTimer = setTimeout(() => setStage('boom'), 950)
        const cardTimer = setTimeout(() => setStage('card'), 1900)
        timersRef.current = { boomTimer, cardTimer }
        return () => {
          clearTimeout(boomTimer)
          clearTimeout(cardTimer)
        }
      }, [])

      useEffect(() => {
        if (!reduced) return
        if (timersRef.current) {
          clearTimeout(timersRef.current.boomTimer)
          clearTimeout(timersRef.current.cardTimer)
          timersRef.current = null
        }
        setStage('card')
      }, [reduced])

      useEffect(() => {
        if (stage === 'card' && cardRef.current) {
          const first = cardRef.current.querySelector('button')
          if (first) first.focus()
        } else if (modalRef.current) {
          modalRef.current.focus()
        }
      }, [stage])

      // Lock page scrolling while the reminder is on screen, except inside a
      // genuinely scrollable card.
      useEffect(() => {
        const modal = modalRef.current
        if (!modal) return undefined
        modal.focus()
        const blockScroll = (event) => {
          const card = event.target && event.target.closest ? event.target.closest('.dbr-card') : null
          if (card && card.scrollHeight > card.clientHeight) return
          event.preventDefault()
        }
        modal.addEventListener('wheel', blockScroll, { passive: false })
        modal.addEventListener('touchmove', blockScroll, { passive: false })
        return () => {
          modal.removeEventListener('wheel', blockScroll)
          modal.removeEventListener('touchmove', blockScroll)
        }
      }, [])

      const onKeyDown = useCallback((event) => {
        if (event.key !== 'Tab') return
        if (stage !== 'card' || !cardRef.current) {
          event.preventDefault()
          if (modalRef.current) modalRef.current.focus()
          return
        }
        const buttons = Array.from(cardRef.current.querySelectorAll('button'))
        if (buttons.length === 0) return
        const first = buttons[0]
        const last = buttons[buttons.length - 1]
        const active = document.activeElement
        if (!cardRef.current.contains(active)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
          return
        }
        if (event.shiftKey && active === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus()
        }
      }, [stage])

      return h('div', {
        className: 'dbr-modal' + (stage === 'boom' ? ' dbr-shake' : ''),
        ref: modalRef,
        tabIndex: -1,
        onKeyDown,
      },
        h('div', { className: 'dbr-backdrop' }),
        stage === 'fly' && h('div', { className: 'dbr-bomb', 'aria-hidden': true },
          h('div', { className: 'dbr-bomb-fly' }, h(BigBomb)),
        ),
        (stage === 'boom' || stage === 'card') && h(Blast, { t }),
        stage === 'card' && h('div', { className: 'dbr-card-wrap' },
          h('div', {
            className: 'dbr-card',
            ref: cardRef,
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'dbr-title',
            'aria-describedby': 'dbr-desc',
            'aria-label': t('reminderDialog'),
          },
            h('div', { className: 'dbr-card-kicker' }, t('reminderKicker')),
            h('div', { className: 'dbr-card-head' },
              h(BombGlyph, { size: 22 }),
              h('h2', { id: 'dbr-title', className: 'dbr-card-title' }, t('reminderTitle')),
            ),
            h('p', { id: 'dbr-desc', className: 'dbr-card-body' }, t('reminderBody')),
            h('div', { className: 'dbr-card-actions' },
              h('button', {
                type: 'button',
                className: 'dbr-btn dbr-btn-primary',
                onClick: onTakeBreak,
              }, t('takeBreak', { n: config.breakMin })),
              h('button', {
                type: 'button',
                className: 'dbr-btn',
                onClick: onDefer,
              }, t('defer', { n: config.deferMin })),
              h('button', {
                type: 'button',
                className: 'dbr-btn dbr-btn-ghost',
                onClick: onSkip,
              }, t('skipBreak')),
            ),
          ),
        ),
      )
    }

    function BreakReminder({ store, ctx, t }) {
      const [, bump] = useState(0)
      const [open, setOpen] = useState(false)
      const [announcement, setAnnouncement] = useState('')
      const [position, setPosition] = useState(loadPosition)
      const [panelStyle, setPanelStyle] = useState(null)
      const capsuleRef = useRef(null)
      const anchorRef = useRef(null)
      const rootRef = useRef(null)
      const dragRef = useRef(null)
      const suppressClickRef = useRef(false)
      const wasPending = useRef(false)
      const prevPhase = useRef('idle')
      useEffect(() => store.subscribe(() => bump((n) => n + 1)), [store])
      useEffect(() => ctx.locale.subscribe(() => bump((n) => n + 1)), [ctx])
      const now = useNow()
      const state = store.state
      const remain = remainingMs(state, now)
      const progress = progressOf(state, now)
      const phaseLabel = state.pending ? t('pending') : t(state.phase === 'work' ? 'work' : state.phase === 'break' ? 'break' : 'idle')
      const timeText = state.phase === 'idle' ? '--:--' : formatTime(remain)
      const active = scheduleKey(now, state.schedule) != null

      const act = useCallback((action) => { store.dispatch(action) }, [store])
      const clampPosition = useCallback((left, top, width, height) => {
        const margin = 8
        const maxLeft = Math.max(margin, window.innerWidth - width - margin)
        const maxTop = Math.max(margin, window.innerHeight - height - margin)
        return {
          left: Math.min(maxLeft, Math.max(margin, left)),
          top: Math.min(maxTop, Math.max(margin, top)),
        }
      }, [])
      const closePanel = useCallback(() => {
        setOpen(false)
        if (capsuleRef.current) capsuleRef.current.focus()
      }, [])
      const computePanelStyle = useCallback(() => {
        const anchor = anchorRef.current
        if (!anchor) return null
        const rect = anchor.getBoundingClientRect()
        const panelWidth = 264
        const panelHeight = 500
        const margin = 8
        const left = Math.min(Math.max(rect.left, margin), Math.max(margin, window.innerWidth - panelWidth - margin))
        const style = { left: (left - rect.left) + 'px', right: 'auto' }
        if (rect.top - panelHeight - 10 >= margin) {
          style.bottom = 'calc(100% + 10px)'
          style.top = 'auto'
        } else {
          style.top = 'calc(100% + 10px)'
          style.bottom = 'auto'
        }
        return style
      }, [])
      const togglePanel = useCallback(() => {
        if (open) {
          setOpen(false)
          return
        }
        setPanelStyle(computePanelStyle())
        setOpen(true)
      }, [open, computePanelStyle])

      useEffect(() => {
        if (wasPending.current && !state.pending && capsuleRef.current) capsuleRef.current.focus()
        wasPending.current = state.pending
      }, [state.pending])

      useEffect(() => {
        if (!active) setOpen(false)
      }, [active])

      useEffect(() => {
        if (prevPhase.current === state.phase) return
        if (prevPhase.current === 'break' && state.phase === 'work') setAnnouncement(t('breakEnded'))
        else if (state.phase === 'idle') setAnnouncement(t('idle'))
        prevPhase.current = state.phase
      }, [state.phase, t])

      useEffect(() => {
        setPosition((current) => {
          if (!current) return current
          const rect = rootRef.current ? rootRef.current.getBoundingClientRect() : null
          const next = clampPosition(current.left, current.top, rect ? rect.width : 160, rect ? rect.height : 130)
          return next.left === current.left && next.top === current.top ? current : next
        })
      }, [clampPosition])

      useEffect(() => {
        const onResize = () => {
          setPosition((current) => {
            if (!current) return current
            const rect = rootRef.current ? rootRef.current.getBoundingClientRect() : null
            const next = clampPosition(current.left, current.top, rect ? rect.width : 160, rect ? rect.height : 130)
            return next.left === current.left && next.top === current.top ? current : next
          })
          if (open) setPanelStyle(computePanelStyle())
        }
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [open, clampPosition, computePanelStyle])

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (anchorRef.current && !anchorRef.current.contains(event.target)) setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            if (capsuleRef.current) capsuleRef.current.focus()
          }
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const onPointerDown = useCallback((event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const node = event.currentTarget
        const rect = node.getBoundingClientRect()
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          moved: false,
          last: null,
          node,
        }
        suppressClickRef.current = false
        try { node.setPointerCapture(event.pointerId) } catch { /* older engines */ }
      }, [])

      const onPointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (!drag.moved && Math.hypot(dx, dy) < 5) return
        if (!drag.moved) {
          drag.moved = true
          suppressClickRef.current = true
          setOpen(false)
        }
        event.preventDefault()
        const next = clampPosition(drag.left + dx, drag.top + dy, drag.width, drag.height)
        drag.last = next
        setPosition(next)
      }, [clampPosition])

      const endDrag = useCallback((event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        try { drag.node.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
        if (drag.moved) {
          // Use the final pointer coordinates so the saved position never lags
          // behind the last rendered frame.
          const dx = event.clientX - drag.startX
          const dy = event.clientY - drag.startY
          const final = event.type === 'pointercancel' && drag.last
            ? drag.last
            : clampPosition(drag.left + dx, drag.top + dy, drag.width, drag.height)
          setPosition(final)
          savePosition(final)
          setTimeout(() => { suppressClickRef.current = false }, 0)
        }
      }, [clampPosition])

      const onCapsuleClick = useCallback(() => {
        if (suppressClickRef.current) return
        togglePanel()
      }, [togglePanel])

      // Outside working days/hours the widget is not shown at all; the store
      // tick keeps the state idle during that time.
      if (!active) return null

      return h('div', {
        className: 'dbr-root',
        ref: rootRef,
        style: position ? { left: position.left + 'px', top: position.top + 'px', right: 'auto', bottom: 'auto' } : undefined,
      },
        h('style', null, CSS),
        h('span', { className: 'dbr-sr', role: 'status', 'aria-live': 'polite' }, announcement),
        h('div', { className: 'dbr-anchor', ref: anchorRef },
          h('button', {
            type: 'button',
            className: 'dbr-capsule',
            ref: capsuleRef,
            onClick: onCapsuleClick,
            onPointerDown,
            onPointerMove,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
            'aria-expanded': open,
            'aria-controls': 'dbr-panel',
            'aria-label': t('capsuleAria', { phase: phaseLabel, time: timeText }),
            title: t('title') + ' · ' + t('dragHint'),
          },
            h('span', { className: 'dbr-bubble' },
              h('span', { className: 'dbr-capsule-phase' }, phaseLabel),
              h('span', { className: 'dbr-capsule-time' }, timeText),
            ),
            h('img', { className: 'dbr-avatar', src: WHALE_GIRL, alt: '', 'aria-hidden': true, draggable: false }),
          ),
          open && h(PhasePanel, {
            t,
            state,
            remain,
            progress,
            style: panelStyle,
            onClose: closePanel,
            onStart: () => act(start),
            onPause: () => act(pause),
            onResume: () => act(resume),
            onSkipPhase: () => act(skipPhase),
            onStop: () => act(stop),
            onConfig: (patch) => act((current) => updateConfig(current, patch)),
            onSchedule: (patch) => act((current) => updateSchedule(current, patch)),
          }),
        ),
        state.pending && h(ReminderOverlay, {
          t,
          config: state.config,
          onTakeBreak: () => act(takeBreak),
          onDefer: () => act(defer),
          onSkip: () => act(skipBreak),
        }),
      )
    }

    // ---- styles (whale-widget card look: white, navy text, thin border) ----

    const CSS = `
      .dbr-root { position: fixed; right: 16px; bottom: 16px; z-index: 9999; color: #203170; font-family: inherit; font-size: 12px; line-height: 1.4; user-select: none; -webkit-user-select: none; pointer-events: auto; }
      .dbr-anchor { position: relative; display: flex; justify-content: flex-end; align-items: flex-end; }
      .dbr-capsule { display: inline-flex; flex-direction: column; align-items: flex-end; gap: 0; padding: 0; border: 0; border-radius: 14px; background: transparent; color: #203170; font: inherit; font-size: 12px; line-height: 1; cursor: grab; touch-action: none; }
      .dbr-capsule:active { cursor: grabbing; }
      .dbr-avatar { display: block; width: 76px; height: 80px; object-fit: contain; object-position: bottom center; filter: drop-shadow(0 6px 10px rgba(0,0,0,.22)); transition: transform .18s ease; pointer-events: none; }
      .dbr-capsule:hover .dbr-avatar { transform: translateY(-3px) rotate(-2deg); }
      .dbr-capsule:active .dbr-avatar { transform: translateY(0) scale(.98); }
      .dbr-bubble { --dbr-bubble-bg: rgba(255,255,255,.95); position: relative; display: inline-flex; align-items: center; gap: 6px; margin-bottom: 7px; padding: 8px 13px; border: 1px solid rgba(32,49,112,.35); border-radius: 14px; background: var(--dbr-bubble-bg); box-shadow: 0 6px 18px rgba(0,0,0,.18); color: #203170; font: inherit; font-size: 12px; font-weight: 600; white-space: nowrap; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
      .dbr-bubble::after { content: ''; position: absolute; right: 26px; bottom: -7px; width: 12px; height: 12px; background: var(--dbr-bubble-bg); border-right: 1px solid rgba(32,49,112,.35); border-bottom: 1px solid rgba(32,49,112,.35); transform: rotate(45deg); }
      .dbr-capsule:hover .dbr-bubble { --dbr-bubble-bg: #fff; }
      .dbr-capsule:focus-visible, .dbr-btn:focus-visible, .dbr-icon-btn:focus-visible, .dbr-input:focus-visible { outline: 2px solid #8A5A00; outline-offset: 2px; }
      .dbr-capsule:focus-visible { outline-offset: 5px; }
      .dbr-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      .dbr-capsule-phase { color: rgba(32,49,112,.75); font-weight: 500; }
      .dbr-capsule-time { font-variant-numeric: tabular-nums; font-weight: 700; font-size: 12.5px; letter-spacing: .3px; }
      .dbr-panel { position: absolute; right: 0; bottom: calc(100% + 10px); width: 264px; max-height: calc(100vh - 96px); overflow-y: auto; box-sizing: border-box; padding: 12px; background: rgba(255,255,255,.96); border: 1px solid rgba(32,49,112,.35); border-radius: 12px; box-shadow: 0 6px 18px rgba(0,0,0,.18); color: #203170; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); user-select: text; -webkit-user-select: text; }
      .dbr-panel * { box-sizing: border-box; }
      .dbr-panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
      .dbr-panel-title { font-size: 12px; font-weight: 700; }
      .dbr-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #203170; font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }
      .dbr-icon-btn:hover { background: rgba(32,49,112,.08); }
      .dbr-time { font-size: 30px; font-weight: 700; line-height: 1.05; font-variant-numeric: tabular-nums; letter-spacing: .5px; }
      .dbr-status { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 11.5px; color: rgba(32,49,112,.75); }
      .dbr-dot { width: 7px; height: 7px; border-radius: 50%; background: #203170; }
      .dbr-dot-break { background: #E7A03C; }
      .dbr-progress { height: 6px; margin-top: 9px; border-radius: 999px; background: rgba(32,49,112,.12); overflow: hidden; }
      .dbr-progress i { display: block; height: 100%; border-radius: 999px; background: #203170; transition: width .25s linear; }
      .dbr-progress-break i { background: #E7A03C; }
      .dbr-actions { display: flex; gap: 6px; margin-top: 11px; }
      .dbr-actions .dbr-btn { flex: 1 1 0; width: auto; padding: 6px 4px; font-size: 11.5px; white-space: nowrap; }
      .dbr-section-title { margin: 13px 0 5px; padding-top: 10px; border-top: 1px solid rgba(32,49,112,.16); font-size: 11.5px; font-weight: 700; color: rgba(32,49,112,.85); }
      .dbr-field { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 0; font-size: 11.5px; color: rgba(32,49,112,.85); }
      .dbr-field-label { white-space: nowrap; }
      .dbr-field-input { display: inline-flex; align-items: center; gap: 4px; }
      .dbr-input { width: 54px; padding: 4px 6px; border: 1px solid rgba(32,49,112,.35); border-radius: 7px; background: #fff; color: #203170; font: inherit; font-size: 11.5px; text-align: right; }
      .dbr-unit { color: rgba(32,49,112,.85); font-size: 11px; }
      .dbr-note { margin-top: 7px; font-size: 10.5px; color: rgba(32,49,112,.85); }
      .dbr-schedule-row { display: flex; gap: 8px; margin-top: 2px; }
      .dbr-schedule-row .dbr-field { flex: 1 1 0; gap: 5px; }
      .dbr-time-field .dbr-input { width: 78px; text-align: center; }
      .dbr-days { display: flex; gap: 4px; margin-top: 7px; }
      .dbr-day { flex: 1 1 0; min-width: 0; padding: 4px 0; border: 1px solid rgba(32,49,112,.3); border-radius: 7px; background: #fff; color: #203170; font: inherit; font-size: 10.5px; cursor: pointer; }
      .dbr-day:hover { background: rgba(32,49,112,.06); }
      .dbr-day-on { background: #203170; border-color: #203170; color: #fff; }
      .dbr-day:focus-visible { outline: 2px solid #8A5A00; outline-offset: 2px; }
      .dbr-warn { margin-top: 6px; font-size: 10.5px; color: #8A2B12; }
      .dbr-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 100%; padding: 9px 12px; border: 1px solid rgba(32,49,112,.35); border-radius: 9px; background: #fff; color: #203170; font: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.2; cursor: pointer; transition: background .15s ease, transform .1s ease; }
      .dbr-btn:hover { background: rgba(32,49,112,.06); }
      .dbr-btn:active { transform: translateY(1px); }
      .dbr-btn-primary { background: #203170; border-color: #203170; color: #fff; }
      .dbr-btn-primary:hover { background: #2b418f; }
      .dbr-btn-ghost { border-color: transparent; background: transparent; color: rgba(32,49,112,.72); font-weight: 500; }
      .dbr-btn-ghost:hover { background: rgba(32,49,112,.06); }

      .dbr-modal { position: fixed; inset: -10px; z-index: 10000; pointer-events: auto; outline: none; }
      .dbr-backdrop { position: absolute; inset: 0; background: rgba(8,12,30,.55); animation: dbr-backdrop-in .25s ease-out both; }
      .dbr-bomb { position: absolute; left: 50%; top: 46%; width: 96px; height: 96px; margin: -48px 0 0 -48px; pointer-events: none; filter: drop-shadow(0 0 14px rgba(255,196,80,.9)) drop-shadow(0 0 36px rgba(247,81,27,.6)); }
      .dbr-bomb-fly { width: 100%; height: 100%; transform-origin: center; animation: dbr-fly .95s cubic-bezier(.3,.02,.62,.98) forwards; }
      .dbr-blast { position: absolute; left: 50%; top: 46%; width: 0; height: 0; pointer-events: none; }
      .dbr-vignette { position: fixed; inset: 0; pointer-events: none; box-shadow: inset 0 0 170px 46px rgba(247,81,27,.65); opacity: 0; animation: dbr-vignette 1s ease-out forwards; }
      .dbr-flash { position: fixed; inset: 0; pointer-events: none; background: radial-gradient(circle at 50% 46%, #fff 0%, rgba(255,240,170,.96) 14%, rgba(255,180,60,.66) 30%, rgba(247,81,27,.26) 50%, rgba(247,81,27,0) 70%); opacity: 0; animation: dbr-flash .6s ease-out forwards; }
      .dbr-fireball { position: absolute; left: 0; top: 0; width: min(64vmin, 620px); height: min(64vmin, 620px); border-radius: 50%; background: radial-gradient(circle, #fff 0%, #FFF3B0 16%, #FFC44D 34%, #FF7A1E 55%, #F7411B 68%, rgba(247,65,27,0) 76%); opacity: 0; animation: dbr-fireball .8s cubic-bezier(.16,.9,.3,1) forwards; }
      .dbr-core { position: absolute; left: 0; top: 0; width: min(22vmin, 220px); height: min(22vmin, 220px); border-radius: 50%; background: radial-gradient(circle, #fff 0%, #FFFBE6 45%, rgba(255,225,120,0) 72%); opacity: 0; animation: dbr-core .55s ease-out forwards; }
      .dbr-flame { position: absolute; left: 0; top: 0; width: var(--s, 80px); height: var(--s, 80px); margin: calc(var(--s, 80px) / -2) 0 0 calc(var(--s, 80px) / -2); border-radius: 50%; background: radial-gradient(circle, rgba(var(--c),.95) 0%, rgba(var(--c),.55) 40%, rgba(var(--c),0) 70%); filter: blur(2px); opacity: 0; animation: dbr-flame .85s cubic-bezier(.15,.75,.3,1) forwards; animation-delay: var(--d, 0ms); }
      .dbr-ring { position: absolute; left: 0; top: 0; width: 110px; height: 110px; margin: -55px 0 0 -55px; border: 5px solid rgba(255,220,150,.95); border-radius: 50%; opacity: 0; animation: dbr-ring .9s cubic-bezier(.16,.8,.24,1) forwards; }
      .dbr-ring-2 { border-color: rgba(255,150,60,.9); animation-delay: 80ms; }
      .dbr-ring-3 { border-color: rgba(247,81,27,.8); animation-delay: 160ms; }
      .dbr-ring-4 { border-color: rgba(32,49,112,.55); animation-delay: 240ms; }
      .dbr-smoke { position: absolute; left: 0; top: 0; width: var(--s, 120px); height: var(--s, 120px); margin: calc(var(--s, 120px) / -2) 0 0 calc(var(--s, 120px) / -2); border-radius: 50%; background: radial-gradient(circle, rgba(52,58,80,.5) 0%, rgba(52,58,80,.25) 45%, rgba(52,58,80,0) 72%); opacity: 0; animation: dbr-smoke 1.35s ease-out forwards; animation-delay: var(--d, 0ms); }
      .dbr-spark { position: absolute; left: 0; top: 0; width: var(--s, 6px); height: var(--s, 6px); margin: calc(var(--s, 6px) / -2) 0 0 calc(var(--s, 6px) / -2); border-radius: 50%; background: var(--c, #F7C948); box-shadow: 0 0 8px var(--c, #F7C948); opacity: 0; animation: dbr-spark .9s cubic-bezier(.16,.75,.3,1) forwards; animation-delay: var(--d, 0ms); }
      .dbr-shard { position: absolute; left: 0; top: 0; width: var(--s, 10px); height: calc(var(--s, 10px) * 1.7); margin: calc(var(--s, 10px) * -.85) 0 0 calc(var(--s, 10px) / -2); border-radius: 2px; background: var(--c, #F7511B); opacity: 0; animation: dbr-shard 1s cubic-bezier(.16,.7,.3,1) forwards; animation-delay: var(--d, 0ms); }
      .dbr-boom-text { position: fixed; left: 50%; top: 38%; transform: translate(-50%, -50%); font-size: clamp(72px, 16vw, 170px); font-weight: 900; font-style: italic; letter-spacing: 3px; color: #FFE45C; text-shadow: 4px 0 0 #203170, -4px 0 0 #203170, 0 4px 0 #203170, 0 -4px 0 #203170, 3px 3px 0 #203170, -3px 3px 0 #203170, 3px -3px 0 #203170, -3px -3px 0 #203170, 0 0 36px rgba(255,180,60,.9), 0 14px 0 rgba(32,49,112,.35); opacity: 0; white-space: nowrap; pointer-events: none; animation: dbr-boom .95s cubic-bezier(.17,.9,.25,1) forwards; }
      .dbr-shake { animation: dbr-shake .6s cubic-bezier(.36,.07,.19,.97); }
      .dbr-card-wrap { position: absolute; left: 50%; top: 50%; width: min(380px, calc(100vw - 32px)); transform: translate(-50%, -50%); }
      .dbr-card { box-sizing: border-box; padding: 18px 20px 18px; border: 1px solid rgba(32,49,112,.35); border-radius: 14px; background: #fff; box-shadow: 0 10px 30px rgba(0,0,0,.3); color: #203170; text-align: left; animation: dbr-card-in .25s ease-out both; user-select: text; -webkit-user-select: text; }
      .dbr-card-kicker { font-size: 11px; font-weight: 700; letter-spacing: 1.2px; color: #8A5A00; text-transform: uppercase; margin-bottom: 7px; }
      .dbr-card-head { display: flex; align-items: center; gap: 9px; }
      .dbr-card-title { margin: 0; font-size: 18px; font-weight: 700; line-height: 1.25; }
      .dbr-card-body { margin: 9px 0 14px; font-size: 12.5px; line-height: 1.65; color: rgba(32,49,112,.8); }
      .dbr-card-actions { display: flex; flex-direction: column; gap: 8px; }

      @keyframes dbr-backdrop-in { from { opacity: 0; } to { opacity: 1; } }
      @keyframes dbr-fly {
        0% { opacity: 0; transform: translate(52vw, 58vh) rotate(-40deg) scale(.35); }
        10% { opacity: 1; }
        55% { transform: translate(16vw, -13vh) rotate(22deg) scale(1.15); }
        100% { opacity: 1; transform: translate(0, 0) rotate(0deg) scale(1.35); }
      }
      @keyframes dbr-vignette {
        0% { opacity: 0; }
        15% { opacity: 1; }
        100% { opacity: 0; }
      }
      @keyframes dbr-flash {
        0% { opacity: 0; }
        10% { opacity: 1; }
        40% { opacity: .75; }
        100% { opacity: 0; }
      }
      @keyframes dbr-fireball {
        0% { opacity: 0; transform: translate(-50%, -50%) scale(.15); }
        18% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
        60% { opacity: .9; transform: translate(-50%, -50%) scale(1.12); }
        100% { opacity: 0; transform: translate(-50%, -50%) scale(1.5); }
      }
      @keyframes dbr-core {
        0% { opacity: 0; transform: translate(-50%, -50%) scale(.3); }
        20% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
        100% { opacity: 0; transform: translate(-50%, -50%) scale(2.2); }
      }
      @keyframes dbr-flame {
        0% { opacity: 0; transform: translate(0, 0) scale(.2); }
        20% { opacity: 1; }
        100% { opacity: 0; transform: translate(var(--dx, 80px), var(--dy, -40px)) scale(1.15); }
      }
      @keyframes dbr-ring {
        0% { opacity: 1; transform: scale(.25); }
        70% { opacity: .6; }
        100% { opacity: 0; transform: scale(11); }
      }
      @keyframes dbr-smoke {
        0% { opacity: 0; transform: translate(0, 0) scale(.2); }
        25% { opacity: .9; }
        100% { opacity: 0; transform: translate(var(--dx, 60px), calc(var(--dy, 40px) - 40px)) scale(1.5); }
      }
      @keyframes dbr-spark {
        0% { opacity: 1; transform: translate(0, 0) scale(1); }
        100% { opacity: 0; transform: translate(var(--dx, 60px), var(--dy, -40px)) scale(.3); }
      }
      @keyframes dbr-shard {
        0% { opacity: 1; transform: translate(0, 0) rotate(0deg); }
        100% { opacity: 0; transform: translate(var(--dx, 100px), var(--dy, -60px)) rotate(var(--r, 360deg)); }
      }
      @keyframes dbr-boom {
        0% { opacity: 0; transform: translate(-50%, -50%) scale(.2) rotate(-16deg); }
        18% { opacity: 1; transform: translate(-50%, -50%) scale(1.15) rotate(-7deg); }
        38% { transform: translate(-50%, -50%) scale(1) rotate(-7deg); }
        75% { opacity: 1; }
        100% { opacity: 0; transform: translate(-50%, -50%) scale(1.08) rotate(-7deg); }
      }
      @keyframes dbr-shake {
        0%, 100% { transform: translate(0, 0); }
        10% { transform: translate(-14px, 9px) rotate(-.9deg); }
        20% { transform: translate(12px, -8px) rotate(.7deg); }
        30% { transform: translate(-10px, -8px) rotate(-.6deg); }
        40% { transform: translate(9px, 7px) rotate(.5deg); }
        50% { transform: translate(-7px, 5px) rotate(-.4deg); }
        60% { transform: translate(6px, -4px) rotate(.3deg); }
        70% { transform: translate(-4px, 3px) rotate(-.2deg); }
        80% { transform: translate(3px, -2px); }
        90% { transform: translate(-1px, 1px); }
      }
      @keyframes dbr-card-in {
        from { opacity: 0; transform: translateY(14px) scale(.96); }
        to { opacity: 1; transform: none; }
      }
      @media (prefers-reduced-motion: reduce) {
        .dbr-bomb, .dbr-blast, .dbr-shake, .dbr-boom-text { display: none !important; animation: none !important; }
        .dbr-backdrop, .dbr-card { animation: none !important; }
        .dbr-avatar { transition: none !important; }
        .dbr-capsule:hover .dbr-avatar { transform: none !important; }
        .dbr-progress i { transition: none !important; }
      }
    `

    // ---- plugin ------------------------------------------------------------

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-break-reminder: zh dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-break-reminder: en dictionary')

        const store = createStore()

        ctx.effect(() => {
          const interval = setInterval(() => store.refresh(), 250)
          const onStorage = (event) => store.sync(event)
          const onVisibility = () => store.refresh()
          window.addEventListener('storage', onStorage)
          document.addEventListener('visibilitychange', onVisibility)
          return () => {
            clearInterval(interval)
            window.removeEventListener('storage', onStorage)
            document.removeEventListener('visibilitychange', onVisibility)
          }
        }, 'dsh-break-reminder: ticker')

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'break-reminder',
          order: 50,
          label: () => t('title'),
          locale: NS,
        }, () => h(BreakReminder, { store, ctx, t })))
      },
      // Exposed for the Node unit tests; the slot host ignores extra fields.
      __core: {
        DEFAULTS,
        SCHEDULE_DEFAULTS,
        LIMITS,
        initialState,
        normalizeConfig,
        normalizeSchedule,
        scheduleKey,
        normalizeState,
        tick,
        start,
        pause,
        resume,
        stop,
        defer,
        takeBreak,
        skipBreak,
        skipPhase,
        updateConfig,
        updateSchedule,
        remainingMs,
        progressOf,
        formatTime,
        loadPosition,
        savePosition,
        createStore,
      },
    }
  },
})
