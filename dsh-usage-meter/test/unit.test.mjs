import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_OPTIONS,
  isPeakAt,
  monthlyView,
  nextPeakBoundary,
  normalizeCommandOutput,
  normalizeOptions,
  normalizeProviderReport,
  windowView,
} from '../index.js'

const utc = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h, min)
// 2026-12-15 is a Tuesday; 2026-12-12 is a Saturday.
const TUESDAY = utc(2026, 12, 15, 0)
const SATURDAY = utc(2026, 12, 12, 0)

test('peak schedule: weekday UTC windows only', () => {
  assert.equal(isPeakAt(TUESDAY + 2 * 3600_000), true)
  assert.equal(isPeakAt(TUESDAY + 5 * 3600_000), false)
  assert.equal(isPeakAt(TUESDAY + 7 * 3600_000), true)
  assert.equal(isPeakAt(TUESDAY + 10 * 3600_000), false)
  // Weekends are fully off-peak even inside a listed range.
  assert.equal(isPeakAt(SATURDAY + 2 * 3600_000), false)
})

test('peak schedule honours custom ranges and the weekday switch', () => {
  const peak = { utcHourRanges: [[12, 14]], weekdaysOnly: false }
  assert.equal(isPeakAt(TUESDAY + 13 * 3600_000, peak), true)
  assert.equal(isPeakAt(SATURDAY + 13 * 3600_000, peak), true)
  assert.equal(isPeakAt(TUESDAY + 11 * 3600_000, peak), false)
})

test('next boundary is the end of the current peak window', () => {
  assert.equal(nextPeakBoundary(TUESDAY + 2 * 3600_000 + 30 * 60_000), utc(2026, 12, 15, 4))
  // From an off-peak hour the next flip is the start of the next window.
  assert.equal(nextPeakBoundary(TUESDAY + 5 * 3600_000), utc(2026, 12, 15, 6))
  // A weekend resolves to Monday's first window.
  assert.equal(nextPeakBoundary(SATURDAY + 2 * 3600_000), utc(2026, 12, 14, 1))
})

test('windowView derives the percentage and keeps an uncapped window honest', () => {
  assert.deepEqual(windowView({ used: 20, cap: 100, exceeded: false, resetAt: 5 }), {
    used: 20, cap: 100, resetAt: 5, exceeded: false, percent: 20,
  })
  const uncapped = windowView({ used: 20, cap: 0, exceeded: false, resetAt: 0 })
  assert.equal(uncapped.percent, null)
  assert.equal(windowView(undefined), null)
})

test('monthlyView derives used from the plan allowance and remaining credits', () => {
  const view = monthlyView(
    { monthlyCredits: 200, currentPeriodEnd: 99 },
    { monthlyCredits: 88, purchasedCredits: 10, freeCredits: 5 },
  )
  assert.equal(view.known, true)
  assert.equal(view.used, 112)
  assert.equal(view.percent, 56)
  assert.equal(view.periodEnd, 99)
  // No limit reported: remaining is shown, never a fabricated percentage.
  const partial = monthlyView(null, { monthlyCredits: 42 })
  assert.equal(partial.known, false)
  assert.equal(partial.percent, null)
  assert.equal(partial.remaining, 42)
  assert.equal(monthlyView(null, null), null)
})

test('normalizeProviderReport folds a provider report into the strip contract', () => {
  const entry = {
    id: 'default',
    label: 'Default',
    configured: true,
    active: true,
    mark: '',
    cooldownUntil: 0,
    report: {
      failures: [],
      account: { id: 'u1', name: 'Ada', userName: 'ada@example.com' },
      credits: {
        monthlyCredits: 88,
        purchasedCredits: 10,
        freeCredits: 5,
        fiveHour: { used: 20, cap: 100, exceeded: false, resetAt: 1000 },
        weekly: { used: 90, cap: 100, exceeded: false, resetAt: 2000 },
      },
      plan: { planId: 'max', name: 'Max', status: 'active', monthlyCredits: 200, currentPeriodEnd: 3000 },
      usage: { totalCount: 12, totalTokensIn: 1000, totalTokensOut: 200, totalCost: 1.5, totalCredits: 112 },
    },
  }
  const normalized = normalizeProviderReport(entry, 'provider')
  assert.equal(normalized.state, 'ok')
  assert.equal(normalized.source, 'provider')
  assert.equal(normalized.account.userName, 'ada@example.com')
  assert.equal(normalized.windows.fiveHour.percent, 20)
  assert.equal(normalized.windows.weekly.percent, 90)
  assert.equal(normalized.monthly.used, 112)
  assert.equal(normalized.plan.name, 'Max')
  assert.equal(normalized.usage.tokensIn, 1000)
})

test('a blocked provider report stays visible as blocked', () => {
  const normalized = normalizeProviderReport({
    id: 'default',
    active: true,
    report: { failures: ['/alpha/whoami: HTTP 401'], blocked: 'invalid-key' },
  }, 'provider')
  assert.equal(normalized.state, 'blocked')
  assert.equal(normalized.blocked, 'invalid-key')
})

test('unreported credit balances are not turned into a 100% monthly window', () => {
  const normalized = normalizeProviderReport({
    id: 'default',
    active: true,
    report: {
      failures: [],
      credits: {
        monthlyCredits: 0,
        purchasedCredits: 0,
        freeCredits: 0,
        monthlyReported: false,
        purchasedReported: false,
        freeReported: false,
        fiveHour: { used: 1, cap: 4, exceeded: false, resetAt: 0 },
      },
      plan: { planId: 'max', name: 'Max', status: 'active', monthlyCredits: 200 },
    },
  }, 'provider')
  assert.equal(normalized.monthly.known, false)
  assert.equal(normalized.monthly.percent, null)
  assert.equal(normalized.monthly.remaining, null)
  assert.equal(normalized.credits.purchased, null)
  assert.equal(normalized.credits.free, null)
  // The reported 5-hour window is still a real window.
  assert.equal(normalized.windows.fiveHour.percent, 25)
})

test('command output accepts the three documented shapes', () => {
  const fromAccounts = normalizeCommandOutput({
    accounts: [{ id: 'a', active: true, report: { credits: { fiveHour: { used: 1, cap: 4, exceeded: false, resetAt: 0 } } } }],
  })
  assert.equal(fromAccounts.windows.fiveHour.percent, 25)

  const fromReport = normalizeCommandOutput({ credits: { weekly: { used: 2, cap: 8, exceeded: false, resetAt: 0 } } })
  assert.equal(fromReport.windows.weekly.percent, 25)

  const fromNormalized = normalizeCommandOutput({
    fiveHour: { used: 3, cap: 10 },
    monthly: { known: true, used: 30, limit: 100, percent: 30 },
  })
  assert.equal(fromNormalized.windows.fiveHour.percent, 30)
  assert.equal(fromNormalized.monthly.percent, 30)

  assert.throws(() => normalizeCommandOutput({ hello: 'world' }), /no usage fields/)
})

test('normalizeOptions keeps defaults and rejects unusable ranges', () => {
  const defaults = normalizeOptions(undefined)
  assert.deepEqual(defaults.peak.utcHourRanges, DEFAULT_OPTIONS.peak.utcHourRanges)
  assert.equal(defaults.refreshMs, DEFAULT_OPTIONS.refreshMs)

  const custom = normalizeOptions({
    refreshMs: 1,
    deepseek: { keyRef: ' MY_KEY ' },
    peak: { utcHourRanges: [[10, 12], [5, 5], 'nope'], weekdaysOnly: false },
  })
  assert.equal(custom.refreshMs, 15_000)
  assert.equal(custom.deepseek.keyRef, 'MY_KEY')
  assert.deepEqual(custom.peak.utcHourRanges, [[10, 12]])
  assert.equal(custom.peak.weekdaysOnly, false)
})
