// Client half of dsh-usage-meter: the compact usage strip that sits in the
// composer tool row immediately before the model selector
// (`conversation.input.right`, highest order), plus its detail popover.
//
// Layout, from left to right:
//   [dot] [DeepSeek balance] [5h bar %] [week bar %] [month bar %] [峰/谷]
// The dot and the trailing badge share the peak/off-peak state and color
// (amber = peak, green = off-peak). Clicking the strip opens a popover with
// the numbers behind it: balance rows, quota windows and their reset times,
// the plan, and the pricing schedule.
//
// Data comes from the Host route `/api-usage-meter` (see index.js). Nothing is
// fetched when the popover is closed beyond the 60 s poll that keeps the strip
// current; a manual refresh button in the popover forces one.

window.__ModuleLoader__.load({
  id: 'dsh-usage-meter',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef, useCallback } = React
    const h = React.createElement

    const NS = 'usage-meter'
    const API = '/api-usage-meter'

    // ---- copy ------------------------------------------------------------

    const ZH = {
      title: '用量与余额',
      openHint: '查看余额、5 小时 / 每周 / 每月配额与峰谷时段',
      refresh: '刷新',
      refreshing: '刷新中…',
      close: '关闭',
      sectionDeepseek: 'DeepSeek 官方余额',
      sectionCommandCode: 'Command Code 配额',
      sectionPeak: '峰谷时段',
      balance: '余额',
      total: '总额',
      granted: '赠金',
      toppedUp: '充值',
      fiveHour: '5 小时窗口',
      weekly: '每周窗口',
      monthly: '每月额度',
      fiveHourShort: '5h',
      weekShort: '周',
      monthShort: '月',
      peakShort: '峰',
      offPeakShort: '谷',
      peakLabel: '峰时',
      offPeakLabel: '谷时',
      peakNow: '当前：峰时（标准价）',
      offPeakNow: '当前：谷时（半价）',
      peakSwitches: '{time} 切换至{state}',
      peakSchedule: '工作日 {ranges}（北京时间）',
      peakScheduleDaily: '每天 {ranges}（北京时间）',
      deepseekNote: 'DeepSeek 官方夜间优惠 00:30–08:30（北京时间）',
      remaining: '剩余',
      resetsIn: '{duration}后重置',
      resetAt: '重置于 {time}',
      unlimited: '不限',
      unconfiguredKey: '未找到凭据 {ref}',
      unconfiguredShort: '未配置',
      invalidKey: '密钥无效或已过期',
      blockedInvalidKey: 'Command Code 拒绝了这个密钥，请在设置中重新配置',
      blockedUnavailable: 'Command Code 服务暂时不可用',
      blockedInvalidResponse: 'Command Code 响应无法读取',
      blockedNetwork: '无法连接 Command Code',
      noData: '暂无数据',
      unavailable: '没有可用的用量来源',
      error: '读取失败',
      errorDetail: '读取失败：{message}',
      staleNote: '上次读取失败，显示的是缓存数据：{message}',
      updated: '更新于 {time}',
      never: '尚未获取',
      loading: '正在读取用量…',
      plan: '套餐',
      account: '账户',
      credits: '额度',
      purchased: '已购',
      free: '赠送',
      usage: '官方用量',
      requests: '请求',
      tokens: 'Token',
      cost: '花费',
      failures: '部分请求未成功：{detail}',
      minutes: '{n} 分',
      hoursMinutes: '{h} 小时 {m} 分',
      days: '{n} 天',
      percent: '{n}%',
    }

    const EN = {
      title: 'Usage & balance',
      openHint: 'Balance, 5-hour / weekly / monthly quota and peak pricing',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      close: 'Close',
      sectionDeepseek: 'DeepSeek official balance',
      sectionCommandCode: 'Command Code quota',
      sectionPeak: 'Peak and off-peak',
      balance: 'Balance',
      total: 'Total',
      granted: 'Granted',
      toppedUp: 'Topped up',
      fiveHour: '5-hour window',
      weekly: 'Weekly window',
      monthly: 'Monthly allowance',
      fiveHourShort: '5h',
      weekShort: 'wk',
      monthShort: 'mo',
      peakShort: 'Peak',
      offPeakShort: 'Off',
      peakLabel: 'peak pricing',
      offPeakLabel: 'off-peak pricing',
      peakNow: 'Now: peak (standard price)',
      offPeakNow: 'Now: off-peak (half price)',
      peakSwitches: 'Switches to {state} at {time}',
      peakSchedule: 'Weekdays {ranges} (UTC+8)',
      peakScheduleDaily: 'Daily {ranges} (UTC+8)',
      deepseekNote: 'DeepSeek official night discount 00:30–08:30 (UTC+8)',
      remaining: 'Remaining',
      resetsIn: 'Resets in {duration}',
      resetAt: 'Resets {time}',
      unlimited: 'Unlimited',
      unconfiguredKey: 'Credential {ref} is not set',
      unconfiguredShort: 'Not set',
      invalidKey: 'Key invalid or expired',
      blockedInvalidKey: 'Command Code rejected this key; set a new one in Settings',
      blockedUnavailable: 'Command Code service is temporarily unavailable',
      blockedInvalidResponse: 'Command Code response could not be read',
      blockedNetwork: 'Command Code is unreachable',
      noData: 'No data',
      unavailable: 'No usage source is available',
      error: 'Read failed',
      errorDetail: 'Read failed: {message}',
      staleNote: 'Last read failed; showing cached data: {message}',
      updated: 'Updated {time}',
      never: 'Not fetched yet',
      loading: 'Reading usage…',
      plan: 'Plan',
      account: 'Account',
      credits: 'Credits',
      purchased: 'Purchased',
      free: 'Free',
      usage: 'Reported usage',
      requests: 'Requests',
      tokens: 'Tokens',
      cost: 'Spend',
      failures: 'Some requests failed: {detail}',
      minutes: '{n} min',
      hoursMinutes: '{h} h {m} min',
      days: '{n} d',
      percent: '{n}%',
    }

    // ---- formatting ------------------------------------------------------

    const CURRENCY_SYMBOLS = { CNY: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£' }

    function formatAmount(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (Math.abs(value) >= 1000) return String(Math.round(value))
      if (Math.abs(value) >= 100) return value.toFixed(1)
      return value.toFixed(2)
    }

    function formatMoney(value, currency) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const symbol = CURRENCY_SYMBOLS[currency] ?? (currency ? `${currency} ` : '')
      return `${symbol}${formatAmount(value)}`
    }

    function clockText(ms, timeZone) {
      if (typeof ms !== 'number' || ms <= 0) return '—'
      const date = new Date(ms)
      const now = new Date()
      const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone })
      if (date.toDateString() === now.toDateString()) return time
      return `${date.getMonth() + 1}/${date.getDate()} ${time}`
    }

    function durationText(ms, t) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      const totalMinutes = Math.max(0, Math.round(ms / 60_000))
      const days = Math.floor(totalMinutes / 1440)
      const hours = Math.floor((totalMinutes % 1440) / 60)
      const minutes = totalMinutes % 60
      if (days > 0) return t('days', { n: days })
      if (hours > 0) return t('hoursMinutes', { h: hours, m: minutes })
      return t('minutes', { n: minutes })
    }

    function severityOf(percent) {
      if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'none'
      if (percent >= 95) return 'bad'
      if (percent >= 80) return 'warn'
      return 'ok'
    }

    // ---- peak schedule (same math as the Host, driven by the report) -----

    function isPeakAt(now, peak) {
      const ranges = Array.isArray(peak?.utcHourRanges) ? peak.utcHourRanges : []
      const date = new Date(now)
      const day = date.getUTCDay()
      if (peak?.weekdaysOnly !== false && (day === 0 || day === 6)) return false
      const hour = date.getUTCHours()
      return ranges.some((range) => Array.isArray(range) && hour >= range[0] && hour < range[1])
    }

    function nextPeakBoundary(now, peak) {
      const state = isPeakAt(now, peak)
      const start = Math.floor(now / 3_600_000) * 3_600_000
      for (let step = 1; step <= 24 * 8; step += 1) {
        const at = start + step * 3_600_000
        if (isPeakAt(at, peak) !== state) return at
      }
      return 0
    }

    // The schedule is a Beijing-time table (UTC+8), so it is formatted in that
    // zone explicitly instead of the browser's own zone.
    function rangeText(ranges) {
      if (!Array.isArray(ranges) || ranges.length === 0) return ''
      return ranges
        .filter((range) => Array.isArray(range) && range.length >= 2)
        .map((range) => {
          const label = (hour) => {
            const date = new Date()
            date.setUTCHours(hour, 0, 0, 0)
            return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })
          }
          return `${label(range[0])}–${label(range[1])}`
        })
        .join(' / ')
    }

    // ---- data ------------------------------------------------------------

    async function requestReport(force) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'report', force: force === true }),
        // The Host may wait on a provider report that talks to several
        // endpoints, so the client budget is wider than one HTTP call.
        signal: AbortSignal.timeout(45_000),
      })
      const payload = await response.json().catch(() => null)
      if (payload === null || payload.ok !== true) {
        throw new Error(payload && payload.error ? String(payload.error) : `HTTP ${response.status}`)
      }
      return payload.value
    }

    /** Poll the Host route only while a supported model is selected. */
    function useReport(enabled) {
      const [state, setState] = useState({ loading: true, error: null, report: null, fetchedAt: 0, busy: false })
      const aliveRef = useRef(true)
      const busyRef = useRef(false)

      useEffect(() => {
        if (enabled !== true) return undefined
        aliveRef.current = true
        let timer = 0
        const schedule = (ms) => {
          window.clearTimeout(timer)
          timer = window.setTimeout(() => { void poll(false) }, Math.max(15_000, Number(ms) || 60_000))
        }
        const poll = async (force) => {
          if (busyRef.current) return
          busyRef.current = true
          try {
            const report = await requestReport(force)
            if (!aliveRef.current) return
            setState({ loading: false, error: null, report, fetchedAt: Date.now(), busy: false })
            schedule(report && report.refreshMs)
          } catch (error) {
            if (!aliveRef.current) return
            setState((previous) => ({
              ...previous,
              loading: false,
              busy: false,
              error: String(error && error.message ? error.message : error),
            }))
            schedule(15_000)
          } finally {
            busyRef.current = false
          }
        }
        void poll(false)
        return () => {
          aliveRef.current = false
          window.clearTimeout(timer)
        }
      }, [enabled])

      const reload = useCallback(() => {
        if (busyRef.current) return
        busyRef.current = true
        setState((previous) => ({ ...previous, busy: true }))
        requestReport(true).then(
          (report) => {
            if (!aliveRef.current) return
            setState({ loading: false, error: null, report, fetchedAt: Date.now(), busy: false })
          },
          (error) => {
            if (!aliveRef.current) return
            setState((previous) => ({
              ...previous,
              busy: false,
              error: String(error && error.message ? error.message : error),
            }))
          },
        ).finally(() => { busyRef.current = false })
      }, [])

      return { ...state, reload }
    }

    function useNow(intervalMs) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
        return () => window.clearInterval(timer)
      }, [intervalMs])
      return now
    }

    // ---- view model ------------------------------------------------------

    /** Which source the selected model belongs to. Only these two get a strip. */
    function modelSource(selection) {
      if (selection === null || selection === undefined) return null
      const provider = typeof selection.provider === 'string' ? selection.provider.toLowerCase() : ''
      if (provider === '') return null
      if (provider.startsWith('deepseek')) return 'deepseek'
      if (provider === 'commandcode' || provider === 'command-code' || provider === 'command_code') return 'commandcode'
      return 'other'
    }

    /**
     * Follow the session's live model selection so the strip shows the balance
     * ONLY while a DeepSeek official model is selected, and the quota windows
     * ONLY while a Command Code model is selected.
     */
    function useCurrentModel(ctx, sessionId) {
      const [selection, setSelection] = useState(null)
      useEffect(() => {
        let disposed = false
        let timer = 0
        let unsubscribe = null
        // The directory may not resolve before the session has a scope: retry
        // shortly instead of staying blank for the rest of the session.
        const connect = () => {
          if (disposed) return
          let store
          try {
            const service = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : undefined
            if (service === undefined || service === null || typeof service.directoryFor !== 'function') {
              timer = window.setTimeout(connect, 1500)
              return
            }
            const directory = service.directoryFor(sessionId)
            store = directory === null || directory === undefined ? undefined : directory.store
          } catch {
            timer = window.setTimeout(connect, 1500)
            return
          }
          if (store === undefined || store === null) {
            timer = window.setTimeout(connect, 1500)
            return
          }
          const read = () => {
            const snapshot = store.getSnapshot()
            const current = snapshot && snapshot.current ? snapshot.current : null
            if (disposed) return
            setSelection(current === null ? null : { provider: current.provider, model: current.model })
          }
          read()
          unsubscribe = typeof store.subscribe === 'function' ? store.subscribe(read) : null
        }
        connect()
        return () => {
          disposed = true
          window.clearTimeout(timer)
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, [ctx, sessionId])
      return selection
    }

    function buildModel(report, now, t, source) {
      const peak = report ? report.peak : null
      const peakNow = peak === null ? null : (isPeakAt(now, peak) ? 'peak' : 'off-peak')
      const deepseek = report && report.deepseek && report.deepseek.state === 'ok' ? report.deepseek : null
      const commandcode = report && report.commandcode
        && (report.commandcode.state === 'ok' || report.commandcode.state === 'blocked')
        ? report.commandcode
        : null
      const balance = source === 'deepseek' && deepseek !== null
        && Array.isArray(deepseek.balances) && deepseek.balances.length > 0
        ? deepseek.balances[0]
        : null
      const windows = []
      const fiveHour = commandcode && commandcode.windows ? commandcode.windows.fiveHour : null
      const weekly = commandcode && commandcode.windows ? commandcode.windows.weekly : null
      const monthly = commandcode ? commandcode.monthly : null
      if (source === 'commandcode' && fiveHour !== null && fiveHour !== undefined) {
        windows.push({ key: 'fiveHour', label: t('fiveHourShort'), view: fiveHour, long: t('fiveHour') })
      }
      if (source === 'commandcode' && weekly !== null && weekly !== undefined) {
        windows.push({ key: 'weekly', label: t('weekShort'), view: weekly, long: t('weekly') })
      }
      if (source === 'commandcode' && monthly !== null && monthly !== undefined && monthly.known === true) {
        windows.push({
          key: 'monthly',
          label: t('monthShort'),
          view: { used: monthly.used, cap: monthly.limit, percent: monthly.percent, exceeded: false, resetAt: monthly.periodEnd || 0 },
          long: t('monthly'),
        })
      }
      // The collapsed circle: the tightest quota window for Command Code, the
      // balance presence for DeepSeek. Colours follow the same severity scale
      // as the expanded bars; the peak/off-peak dot is drawn separately.
      let ring
      if (source === 'deepseek') {
        ring = {
          pct: balance === null ? 0 : 100,
          sev: balance === null ? 'none' : 'brand',
          glyph: '¥',
        }
      } else {
        const percents = windows
          .map((window) => window.view.percent)
          .filter((percent) => typeof percent === 'number' && Number.isFinite(percent))
        const worst = percents.length === 0 ? null : Math.max(...percents)
        ring = {
          pct: worst === null ? 0 : worst,
          sev: severityOf(worst),
          glyph: worst === null ? '—' : String(Math.round(worst)),
        }
      }
      return { peak, peakNow, deepseek, commandcode, balance, windows, ring }
    }

    // ---- components ------------------------------------------------------

    function WindowRow(props) {
      const { label, view, t } = props
      const percent = typeof view.percent === 'number' ? view.percent : null
      const severity = severityOf(percent)
      const usedText = typeof view.used === 'number' ? formatAmount(view.used) : '—'
      const capText = typeof view.cap === 'number' && view.cap > 0 ? formatAmount(view.cap) : t('unlimited')
      const reset = view.resetAt > Date.now()
        ? t('resetsIn', { duration: durationText(view.resetAt - Date.now(), t) })
        : (view.resetAt > 0 ? t('resetAt', { time: clockText(view.resetAt) }) : '')
      return h('div', { className: 'dum-row dum-row-window', 'data-sev': severity },
        h('div', { className: 'dum-row-head' },
          h('span', { className: 'dum-row-label' }, label),
          h('span', { className: 'dum-row-value' },
            h('b', null, `${usedText} / ${capText}`),
            percent === null ? null : h('em', null, t('percent', { n: percent })))),
        h('div', { className: 'dum-bar' }, h('i', {
          style: { width: `${percent !== null && percent > 0 ? Math.min(100, Math.max(percent, 2)) : 0}%` },
        })),
        reset === '' ? null : h('div', { className: 'dum-row-sub' }, reset))
    }

    const BLOCK_REASONS = {
      'invalid-key': 'blockedInvalidKey',
      'service-unavailable': 'blockedUnavailable',
      'invalid-response': 'blockedInvalidResponse',
      network: 'blockedNetwork',
    }

    /** What the strip says when it has no number to show, and why. */
    function emptyStateOf(report, loading, t) {
      if (loading) return { label: t('loading'), tone: 'loading' }
      if (report === null || report === undefined) return { label: t('error'), tone: 'error' }
      const deepseek = report.deepseek
      const commandcode = report.commandcode
      const deepseekBad = deepseek && (deepseek.state === 'error' || deepseek.state === 'invalid-key')
      const commandBad = commandcode && (commandcode.state === 'blocked' || commandcode.state === 'unavailable')
      if (deepseekBad || commandBad) return { label: t('error'), tone: 'error' }
      const deepseekUnset = deepseek && deepseek.state === 'unconfigured'
      const commandUnset = commandcode && commandcode.state === 'unconfigured'
      if (deepseekUnset || commandUnset) return { label: t('unconfiguredShort'), tone: 'idle' }
      return { label: t('noData'), tone: 'idle' }
    }

    function MeterPopover(props) {
      const { model, report, state, t, position, onRefresh, panelRef } = props
      const now = Date.now()
      const deepseek = report ? report.deepseek : null
      const commandcode = report ? report.commandcode : null
      const peakNow = model.peakNow
      const transition = model.peak ? nextPeakBoundary(now, model.peak) : 0

      const sections = []

      // DeepSeek balance
      const deepseekLines = []
      if (deepseek === null || deepseek === undefined) {
        deepseekLines.push(h('div', { key: 'off', className: 'dum-note' }, t('unavailable')))
      } else if (deepseek.state === 'unconfigured') {
        deepseekLines.push(h('div', { key: 'nc', className: 'dum-note' }, t('unconfiguredKey', { ref: deepseek.keyRef })))
      } else if (deepseek.state === 'invalid-key') {
        deepseekLines.push(h('div', { key: 'ik', className: 'dum-note dum-note-bad' }, t('invalidKey')))
      } else if (deepseek.state === 'error') {
        deepseekLines.push(h('div', { key: 'er', className: 'dum-note dum-note-bad' },
          t('errorDetail', { message: deepseek.error ?? '' })))
      } else if (Array.isArray(deepseek.balances) && deepseek.balances.length > 0) {
        for (const row of deepseek.balances) {
          deepseekLines.push(h('div', { key: `${row.currency}-t`, className: 'dum-row' },
            h('span', { className: 'dum-row-label' }, `${t('total')}${row.currency ? ` · ${row.currency}` : ''}`),
            h('b', { className: 'dum-row-value' }, formatMoney(row.total, row.currency))))
          deepseekLines.push(h('div', { key: `${row.currency}-g`, className: 'dum-row dum-row-quiet' },
            h('span', { className: 'dum-row-label' }, t('granted')),
            h('span', { className: 'dum-row-value' }, formatMoney(row.granted, row.currency))))
          deepseekLines.push(h('div', { key: `${row.currency}-u`, className: 'dum-row dum-row-quiet' },
            h('span', { className: 'dum-row-label' }, t('toppedUp')),
            h('span', { className: 'dum-row-value' }, formatMoney(row.toppedUp, row.currency))))
        }
      } else {
        deepseekLines.push(h('div', { key: 'empty', className: 'dum-note' }, t('noData')))
      }
      deepseekLines.push(h('div', { key: 'note', className: 'dum-note dum-note-dim' }, t('deepseekNote')))
      sections.push(h('section', { key: 'ds', className: 'dum-section' },
        h('h4', null, t('sectionDeepseek')), ...deepseekLines))

      // Command Code quota
      const commandLines = []
      if (commandcode === null || commandcode === undefined) {
        commandLines.push(h('div', { key: 'off', className: 'dum-note' }, t('unavailable')))
      } else if (commandcode.state === 'unavailable') {
        commandLines.push(h('div', { key: 'na', className: 'dum-note' }, t('noData')))
        if (Array.isArray(commandcode.failures) && commandcode.failures.length > 0) {
          commandLines.push(h('div', { key: 'fail', className: 'dum-note dum-note-dim' },
            t('failures', { detail: commandcode.failures.slice(0, 3).join(' · ') })))
        }
      } else {
        if (commandcode.state === 'blocked') {
          commandLines.push(h('div', { key: 'blocked', className: 'dum-note dum-note-bad' },
            t(BLOCK_REASONS[commandcode.blocked] ?? 'noData')))
          if (Array.isArray(commandcode.failures) && commandcode.failures.length > 0) {
            commandLines.push(h('div', { key: 'blocked-fail', className: 'dum-note dum-note-dim' },
              t('failures', { detail: commandcode.failures.slice(0, 3).join(' · ') })))
          }
        }
        if (commandcode.account) {
          const who = commandcode.account.userName || commandcode.account.name
          if (who) {
            commandLines.push(h('div', { key: 'acc', className: 'dum-row dum-row-quiet' },
              h('span', { className: 'dum-row-label' }, t('account')),
              h('span', { className: 'dum-row-value' }, who)))
          }
        }
        if (commandcode.plan && (commandcode.plan.name || commandcode.plan.id)) {
          commandLines.push(h('div', { key: 'plan', className: 'dum-row dum-row-quiet' },
            h('span', { className: 'dum-row-label' }, t('plan')),
            h('span', { className: 'dum-row-value' },
              [commandcode.plan.name || commandcode.plan.id, commandcode.plan.status].filter(Boolean).join(' · '))))
        }
        const fiveHour = commandcode.windows ? commandcode.windows.fiveHour : null
        const weekly = commandcode.windows ? commandcode.windows.weekly : null
        if (fiveHour) commandLines.push(h(WindowRow, { key: '5h', label: t('fiveHour'), view: fiveHour, t }))
        if (weekly) commandLines.push(h(WindowRow, { key: 'wk', label: t('weekly'), view: weekly, t }))
        const monthly = commandcode.monthly
        if (monthly) {
          if (monthly.known) {
            commandLines.push(h(WindowRow, {
              key: 'mo',
              label: t('monthly'),
              view: { used: monthly.used, cap: monthly.limit, percent: monthly.percent, exceeded: false, resetAt: monthly.periodEnd || 0 },
              t,
            }))
          } else if (typeof monthly.remaining === 'number') {
            commandLines.push(h('div', { key: 'mo-r', className: 'dum-row dum-row-quiet' },
              h('span', { className: 'dum-row-label' }, `${t('monthly')} · ${t('remaining')}`),
              h('span', { className: 'dum-row-value' }, formatAmount(monthly.remaining))))
          }
        }
        const credits = commandcode.credits
        if (credits) {
          const parts = []
          if (typeof credits.purchased === 'number') parts.push(`${t('purchased')} ${formatAmount(credits.purchased)}`)
          if (typeof credits.free === 'number') parts.push(`${t('free')} ${formatAmount(credits.free)}`)
          if (parts.length > 0) {
            commandLines.push(h('div', { key: 'cr', className: 'dum-row dum-row-quiet' },
              h('span', { className: 'dum-row-label' }, t('credits')),
              h('span', { className: 'dum-row-value' }, parts.join(' · '))))
          }
        }
        const usage = commandcode.usage
        if (usage) {
          const parts = []
          if (typeof usage.requests === 'number') parts.push(`${t('requests')} ${Math.round(usage.requests)}`)
          if (typeof usage.tokensIn === 'number' && typeof usage.tokensOut === 'number') {
            parts.push(`${t('tokens')} ${Math.round(usage.tokensIn + usage.tokensOut)}`)
          }
          if (typeof usage.cost === 'number') parts.push(`${t('cost')} ${formatMoney(usage.cost, 'USD')}`)
          if (parts.length > 0) {
            commandLines.push(h('div', { key: 'use', className: 'dum-row dum-row-quiet' },
              h('span', { className: 'dum-row-label' }, t('usage')),
              h('span', { className: 'dum-row-value' }, parts.join(' · '))))
          }
        }
      }
      sections.push(h('section', { key: 'cc', className: 'dum-section' },
        h('h4', null, t('sectionCommandCode')), ...commandLines))

      // Peak / off-peak
      const peakLines = []
      if (model.peak === null) {
        peakLines.push(h('div', { key: 'na', className: 'dum-note' }, t('noData')))
      } else {
        peakLines.push(h('div', {
          key: 'now',
          className: 'dum-peak-now',
          'data-state': peakNow,
        }, h('i', { className: 'dum-dot', 'data-state': peakNow }), peakNow === 'peak' ? t('peakNow') : t('offPeakNow')))
        if (transition > 0) {
          peakLines.push(h('div', { key: 'sw', className: 'dum-note' }, t('peakSwitches', {
            time: clockText(transition, 'Asia/Shanghai'),
            state: peakNow === 'peak' ? t('offPeakLabel') : t('peakLabel'),
          })))
        }
        peakLines.push(h('div', { key: 'sched', className: 'dum-note dum-note-dim' },
          t(model.peak.weekdaysOnly !== false ? 'peakSchedule' : 'peakScheduleDaily', {
            ranges: rangeText(model.peak.utcHourRanges),
          })))
      }
      sections.push(h('section', { key: 'peak', className: 'dum-section' },
        h('h4', null, t('sectionPeak')), ...peakLines))

      return h('div', {
        className: 'dum-pop',
        role: 'dialog',
        'aria-label': t('title'),
        tabIndex: -1,
        style: position,
        ref: panelRef,
      },
        h('div', { className: 'dum-pop-head' },
          h('h3', null, t('title')),
          h('div', { className: 'dum-pop-actions' },
            h('button', {
              type: 'button',
              className: 'dum-mini',
              onClick: onRefresh,
              disabled: state.busy === true,
            }, state.busy === true ? t('refreshing') : t('refresh')),
            h('button', { type: 'button', className: 'dum-mini dum-mini-close', onClick: props.onClose }, t('close')))),
        state.error !== null && state.error !== undefined
          ? h('div', { className: 'dum-note dum-note-bad' }, state.report
              ? t('staleNote', { message: state.error })
              : t('errorDetail', { message: state.error }))
          : null,
        ...sections,
        h('div', { className: 'dum-pop-foot' },
          state.fetchedAt > 0 ? t('updated', { time: clockText(state.fetchedAt) }) : t('never')))
    }

    function UsageStrip(props) {
      // `t` comes from the registration's `locale` namespace (the renderer
      // refreshes it on a language switch); the apply-time binding is only the
      // fallback for compositions that hand us no `t` seat.
      const t = typeof props.t === 'function' ? props.t : props.localeTranslate
      const selection = useCurrentModel(props.ctx, props.sessionId)
      const source = modelSource(selection)
      const show = source === 'deepseek' || source === 'commandcode'
      const state = useReport(show)
      const now = useNow(30_000)
      const [hover, setHover] = useState(false)
      const [open, setOpen] = useState(false)
      const [position, setPosition] = useState({ left: 0, bottom: 0, opacity: 0 })
      const anchorRef = useRef(null)
      const panelRef = useRef(null)
      const Portal = typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal() : null

      const model = buildModel(state.report, now, t, source)
      const expanded = show && (hover || open)

      const place = useCallback(() => {
        const anchor = anchorRef.current
        if (anchor === null || anchor === undefined) return
        const rect = anchor.getBoundingClientRect()
        const width = 340
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
        const bottom = Math.max(8, window.innerHeight - rect.top + 8)
        setPosition({ left, bottom, opacity: 1 })
      }, [])

      useEffect(() => {
        if (!open) return undefined
        place()
        const panel = panelRef.current
        if (panel !== null && typeof panel.focus === 'function') panel.focus()
        const onPointerDown = (event) => {
          const anchor = anchorRef.current
          const panel = panelRef.current
          const target = event.target
          if (anchor !== null && anchor.contains(target)) return
          if (panel !== null && panel.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          // The composer also arbitrates Escape; while this popover is open it
          // owns the key so one press closes the popover only.
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }
        const onResize = () => place()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', onResize)
        window.addEventListener('scroll', onResize, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', onResize)
          window.removeEventListener('scroll', onResize, true)
          if (panel !== null && panel.contains(document.activeElement)) {
            const anchor = anchorRef.current
            if (anchor !== null && typeof anchor.focus === 'function') anchor.focus()
          }
        }
      }, [open, place])

      // A model switch away from the two supported providers closes the
      // popover and removes the strip; it must not linger for the old model.
      useEffect(() => {
        if (!show) setOpen(false)
      }, [show])

      const balanceText = model.balance === null ? null : formatMoney(model.balance.total, model.balance.currency)
      const anyData = balanceText !== null || model.windows.length > 0
      const emptyState = anyData ? null : emptyStateOf(state.report, state.loading, t)
      const stale = state.error !== null && state.error !== undefined && state.report !== null && state.report !== undefined
      const peakAttr = model.peakNow ?? 'unknown'
      const peakTitle = model.peak === null
        ? t('noData')
        : `${model.peakNow === 'peak' ? t('peakNow') : t('offPeakNow')} · ${t('peakSchedule', {
            ranges: rangeText(model.peak.utcHourRanges),
          })}`

      const tooltipParts = [t('openHint')]
      if (balanceText !== null) tooltipParts.push(`${t('balance')} ${balanceText}`)
      for (const window of model.windows) {
        tooltipParts.push(`${window.long} ${window.view.percent === null ? t('unlimited') : t('percent', { n: window.view.percent })}`)
      }
      tooltipParts.push(peakTitle)

      const pill = show ? h('button', {
        type: 'button',
        ref: anchorRef,
        className: 'dum-pill',
        'data-expanded': expanded ? '' : undefined,
        'data-open': open ? '' : undefined,
        'data-empty': anyData ? undefined : '',
        'data-tone': emptyState === null ? undefined : emptyState.tone,
        'data-stale': stale ? '' : undefined,
        'aria-expanded': open,
        'aria-haspopup': 'dialog',
        'aria-label': tooltipParts.join(' · '),
        title: tooltipParts.join('\n'),
        onClick: () => setOpen((value) => !value),
        onMouseDown: (event) => event.preventDefault(),
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onFocus: () => setHover(true),
        onBlur: () => setHover(false),
      },
        h('span', {
          className: 'dum-ring',
          'data-sev': model.ring.sev,
          style: { '--dum-pct': model.ring.pct },
        },
          h('i', { className: 'dum-ring-track', 'aria-hidden': true }),
          h('span', { className: 'dum-ring-glyph', 'aria-hidden': true }, model.ring.glyph),
          h('span', { className: 'dum-ring-dot', 'data-state': peakAttr, 'aria-hidden': true })),
        h('span', { className: 'dum-body' },
          stale ? h('span', { className: 'dum-stale', title: state.error }, '!') : null,
          balanceText === null
            ? null
            : h('span', { className: 'dum-bal' }, h('span', { className: 'dum-bal-key' }, 'DS'), h('b', null, balanceText)),
          anyData || emptyState === null ? null : h('span', { className: 'dum-empty' }, emptyState.label),
          model.windows.map((window) => h('span', {
            key: window.key,
            className: `dum-win dum-win-${window.key}`,
            'data-sev': severityOf(window.view.percent),
            title: `${window.long} ${window.view.percent === null ? t('unlimited') : t('percent', { n: window.view.percent })}`,
          },
            h('span', { className: 'dum-win-label' }, window.label),
            h('span', { className: 'dum-win-bar' }, h('i', {
              style: {
                width: `${typeof window.view.percent === 'number' && window.view.percent > 0
                  ? Math.min(100, Math.max(window.view.percent, 2))
                  : 0}%`,
              },
            })),
            h('b', { className: 'dum-win-pct' },
              window.view.percent === null ? '∞' : t('percent', { n: window.view.percent })))),
          h('span', { className: 'dum-peak', 'data-state': peakAttr },
            peakAttr === 'peak' ? t('peakShort') : peakAttr === 'off-peak' ? t('offPeakShort') : '—')))
        : null

      const popover = show && open && Portal !== null
        ? h(Portal, { onKeyDownCapture: (event) => { if (event.key === 'Escape') setOpen(false) } },
            h(MeterPopover, {
              model,
              report: state.report,
              state,
              t,
              position,
              panelRef,
              onRefresh: state.reload,
              onClose: () => setOpen(false),
            }))
        : null

      return h('div', { className: 'dum-root' },
        h('style', null, CSS),
        pill,
        popover)
    }

    // ---- styles ----------------------------------------------------------

    const CSS = `
      .dum-root { display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
      /* Collapsed: a 30px circle with a progress ring. Hover or focus stretches
         it into the full row; the stretch is a max-width transition so the
         ring stays anchored on the left. */
      .dum-pill { display: inline-flex; align-items: center; height: 30px; max-width: 32px; padding: 0 3px; overflow: hidden; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 1; cursor: pointer; white-space: nowrap; min-width: 0; font-variant-numeric: tabular-nums; transition: max-width .18s ease, background-color .15s ease, border-color .15s ease, color .15s ease; }
      .dum-pill[data-expanded] { max-width: 480px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dum-pill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dum-pill[data-open] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); color: var(--dsw-alias-label-primary); }
      .dum-pill[data-empty] { color: var(--dsw-alias-label-tertiary); }
      .dum-pill[data-tone='error'] { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
      .dum-pill[data-tone='error'] .dum-empty { color: inherit; }
      .dum-pill[data-stale] .dum-win-pct, .dum-pill[data-stale] .dum-bal b { opacity: .62; }
      .dum-pill:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .dum-stale { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border-radius: 50%; font-size: 10px; font-weight: 700; color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent); }

      .dum-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
      .dum-dot[data-state='peak'] { background: var(--dsw-alias-state-warn-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 20%, transparent); }
      .dum-dot[data-state='off-peak'] { background: var(--dsw-alias-state-success-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent); }

      .dum-ring { position: relative; flex: none; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; --dum-sev: var(--dsw-alias-label-tertiary); }
      .dum-ring[data-sev='ok'] { --dum-sev: var(--dsw-alias-state-success-primary); }
      .dum-ring[data-sev='warn'] { --dum-sev: var(--dsw-alias-state-warn-primary); }
      .dum-ring[data-sev='bad'] { --dum-sev: var(--dsw-alias-state-error-primary); }
      .dum-ring[data-sev='none'] { --dum-sev: var(--dsw-alias-label-tertiary); }
      .dum-ring[data-sev='brand'] { --dum-sev: var(--dsw-alias-brand-primary); }
      .dum-ring-track { position: absolute; inset: 0; border-radius: 50%; background: conic-gradient(var(--dum-sev) calc(var(--dum-pct, 0) * 1%), color-mix(in srgb, var(--dsw-alias-label-tertiary) 22%, transparent) 0); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px)); mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px)); }
      .dum-ring-glyph { position: relative; font-size: 9.5px; font-weight: 650; line-height: 1; color: var(--dsw-alias-label-secondary); }
      .dum-ring-dot { position: absolute; top: 0; right: 0; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
      .dum-ring-dot[data-state='peak'] { background: var(--dsw-alias-state-warn-primary); }
      .dum-ring-dot[data-state='off-peak'] { background: var(--dsw-alias-state-success-primary); }
      .dum-pill[data-expanded] .dum-ring-dot { display: none; }

      .dum-body { display: inline-flex; align-items: center; gap: 6px; padding: 0 6px 0 5px; opacity: 0; transition: opacity .12s ease; }
      .dum-pill[data-expanded] .dum-body { opacity: 1; }

      .dum-bal { display: inline-flex; align-items: baseline; gap: 3px; color: var(--dsw-alias-label-primary); }
      .dum-bal-key { font-size: 9.5px; letter-spacing: .04em; color: var(--dsw-alias-label-tertiary); }
      .dum-bal b { font-weight: 600; }

      .dum-empty { color: var(--dsw-alias-label-tertiary); }

      .dum-win { display: inline-flex; align-items: center; gap: 4px; --dum-sev: var(--dsw-alias-state-success-primary); }
      .dum-win[data-sev='warn'] { --dum-sev: var(--dsw-alias-state-warn-primary); }
      .dum-win[data-sev='bad'] { --dum-sev: var(--dsw-alias-state-error-primary); }
      .dum-win[data-sev='none'] { --dum-sev: var(--dsw-alias-label-tertiary); }
      .dum-win-label { font-size: 10px; color: var(--dsw-alias-label-tertiary); }
      .dum-win-bar { display: inline-block; width: 18px; height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--dum-sev) 20%, transparent); overflow: hidden; }
      .dum-win-bar i { display: block; height: 100%; border-radius: 999px; background: var(--dum-sev); }
      .dum-win-pct { font-weight: 600; color: var(--dum-sev); }

      .dum-peak { flex: none; display: inline-flex; align-items: center; height: 16px; padding: 0 5px; border-radius: 5px; font-size: 10px; font-weight: 650; letter-spacing: .02em; }
      .dum-peak[data-state='peak'] { color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); }
      .dum-peak[data-state='off-peak'] { color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent); }
      .dum-peak[data-state='unknown'] { color: var(--dsw-alias-label-tertiary); background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 12%, transparent); }

      .dum-pop { position: fixed; z-index: 1000; box-sizing: border-box; width: 340px; max-width: calc(100vw - 16px); max-height: min(64vh, 560px); overflow: auto; padding: 12px 14px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: 0 18px 48px color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent); font-size: 12px; line-height: 1.45; }
      .dum-pop:focus { outline: none; }
      .dum-pop-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
      .dum-pop-head h3 { flex: 1; margin: 0; font-size: 12.5px; font-weight: 700; }
      .dum-pop-actions { display: flex; gap: 4px; }
      .dum-mini { font: inherit; font-size: 11px; line-height: 22px; min-height: 24px; padding: 0 9px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .dum-mini:hover:enabled { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dum-mini:disabled { opacity: .5; cursor: default; }
      .dum-section { padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dum-section h4 { margin: 0 0 6px; font-size: 10.5px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary); }
      .dum-row { display: flex; align-items: baseline; gap: 8px; padding: 2px 0; }
      .dum-row-head { display: flex; align-items: baseline; gap: 8px; justify-content: space-between; }
      .dum-row-label { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dum-row-value { margin-left: auto; display: inline-flex; align-items: baseline; gap: 6px; font-variant-numeric: tabular-nums; }
      .dum-row-value b { font-weight: 600; }
      .dum-row-value em { font-style: normal; font-weight: 650; color: var(--dum-sev, var(--dsw-alias-label-secondary)); }
      .dum-row-quiet .dum-row-label, .dum-row-quiet .dum-row-value { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dum-row-window { flex-direction: column; align-items: stretch; gap: 4px; padding: 4px 0; --dum-sev: var(--dsw-alias-state-success-primary); }
      .dum-row-window[data-sev='warn'] { --dum-sev: var(--dsw-alias-state-warn-primary); }
      .dum-row-window[data-sev='bad'] { --dum-sev: var(--dsw-alias-state-error-primary); }
      .dum-row-window[data-sev='none'] { --dum-sev: var(--dsw-alias-label-tertiary); }
      .dum-bar { height: 5px; border-radius: 999px; background: color-mix(in srgb, var(--dum-sev) 20%, transparent); overflow: hidden; }
      .dum-bar i { display: block; height: 100%; border-radius: 999px; background: var(--dum-sev); transition: width .3s ease; }
      .dum-row-sub { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; }
      .dum-note { color: var(--dsw-alias-label-secondary); font-size: 11px; padding: 2px 0; overflow-wrap: anywhere; }
      .dum-note-dim { color: var(--dsw-alias-label-tertiary); }
      .dum-note-bad { color: var(--dsw-alias-state-error-primary); }
      .dum-peak-now { display: flex; align-items: center; gap: 7px; font-size: 11.5px; font-weight: 600; padding: 2px 0 4px; }
      .dum-peak-now[data-state='peak'] { color: var(--dsw-alias-state-warn-primary); }
      .dum-peak-now[data-state='off-peak'] { color: var(--dsw-alias-state-success-primary); }
      .dum-pop-foot { padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); font-size: 10.5px; }

      /* The composer tool row is an anonymous inline-size container (host
         InputBar.module.css), so the strip collapses against the ROW width,
         not the viewport: a narrow composer inside a wide window still fits. */
      @container (max-width: 760px) { .dum-bal { display: none; } }
      @container (max-width: 660px) { .dum-win-monthly { display: none; } }
      @container (max-width: 580px) { .dum-win-weekly { display: none; } }
      @container (max-width: 500px) { .dum-win-bar { display: none; } }
      @container (max-width: 430px) { .dum-win-label { display: none; } }
      @media (prefers-reduced-motion: reduce) { .dum-bar i { transition: none; } }
    `

    // ---- plugin ----------------------------------------------------------

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-usage-meter: zh dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-usage-meter: en dictionary')

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'usage-meter',
          order: 900,
          label: () => t('title'),
          locale: NS,
        }, (props) => h(UsageStrip, { ...props, ctx, localeTranslate: t })))
      },
    }
  },
})
