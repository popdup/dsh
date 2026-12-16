// Host half of dsh-usage-meter.
//
// One route, POST /api-usage-meter:
//   { action: 'report', force?: boolean } -> { ok: true, value: UsageReport }
//
// UsageReport (the contract the composer strip renders):
//   { now, refreshMs, peak, deepseek, commandcode }
//
// Data sources, newest Harness facilities first:
//   1. `commandcodeUsage` — the Host service provided by the installed Command
//      Code provider plugin (`@mars-sea/dsh-commandcode-provider`). This is the
//      "command provider" path: the provider already owns key rotation, org
//      scoping and the /alpha billing endpoints, so we read its report instead
//      of re-implementing the client.
//   2. `commandcode.command` — an optional shell command whose stdout is JSON
//      (normalized shape, a provider-style report, or a `{ accounts: [...] }`
//      payload). Use this for any provider that only exposes a CLI.
//   3. Direct HTTP against the Command Code billing endpoints (`/alpha/whoami`,
//      `/alpha/billing/credits`, `/alpha/billing/subscriptions`) with a key
//      resolved from the credentials service.
//   4. DeepSeek's official `GET /user/balance`, keyed by a credential ref
//      (default `DEEPSEEK_API_KEY`).
//
// Nothing here persists: every number is re-read (or served from a short
// in-memory cache) so a rotated key or a spent quota shows up on the next poll.

import { execFile } from 'node:child_process'

/** Exact route the Web client posts to. */
const ROUTE_PATH = '/api-usage-meter'

/** Lowest refresh interval the client may ask for on its own. */
const MIN_REFRESH_MS = 15_000

/** Defaults; a profile patch can override every field through the row config. */
export const DEFAULT_OPTIONS = {
  refreshMs: 60_000,
  requestTimeoutMs: 8_000,
  deepseek: {
    enabled: true,
    keyRef: 'DEEPSEEK_API_KEY',
    baseURL: 'https://api.deepseek.com',
  },
  commandcode: {
    enabled: true,
    // auto: provider service -> command (when configured) -> direct HTTP.
    mode: 'auto',
    keyRefs: ['COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY'],
    apiBase: 'https://api.commandcode.ai',
    command: '',
    timeoutMs: 20_000,
  },
  peak: {
    // UTC hour-of-day ranges, end-exclusive. Command Code prices DeepSeek
    // models by time of day: 01-04 and 06-10 UTC on weekdays, which is
    // 09:00-12:00 and 14:00-18:00 in Asia/Shanghai.
    utcHourRanges: [[1, 4], [6, 10]],
    weekdaysOnly: true,
  },
}

// ---- small helpers -------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finite(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function messageOf(error) {
  if (error === null || error === undefined) return 'unknown error'
  if (typeof error === 'string') return error
  if (typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

function clampRanges(input) {
  if (!Array.isArray(input)) return DEFAULT_OPTIONS.peak.utcHourRanges
  const ranges = []
  for (const candidate of input) {
    if (!Array.isArray(candidate) || candidate.length < 2) continue
    const start = finite(candidate[0])
    const end = finite(candidate[1])
    if (start === null || end === null) continue
    if (start < 0 || start > 24 || end < 0 || end > 24 || end <= start) continue
    ranges.push([start, end])
  }
  return ranges.length > 0 ? ranges : DEFAULT_OPTIONS.peak.utcHourRanges
}

/** Merge one config object over the defaults, ignoring unknown shapes. */
export function normalizeOptions(raw) {
  const source = isRecord(raw) ? raw : {}
  const deepseek = isRecord(source.deepseek) ? source.deepseek : {}
  const commandcode = isRecord(source.commandcode) ? source.commandcode : {}
  const peak = isRecord(source.peak) ? source.peak : {}
  return {
    refreshMs: Math.max(MIN_REFRESH_MS, finite(source.refreshMs) ?? DEFAULT_OPTIONS.refreshMs),
    requestTimeoutMs: Math.max(1_000, finite(source.requestTimeoutMs) ?? DEFAULT_OPTIONS.requestTimeoutMs),
    deepseek: {
      enabled: deepseek.enabled !== false,
      keyRef: typeof deepseek.keyRef === 'string' && deepseek.keyRef.trim() !== ''
        ? deepseek.keyRef.trim()
        : DEFAULT_OPTIONS.deepseek.keyRef,
      baseURL: typeof deepseek.baseURL === 'string' && deepseek.baseURL.trim() !== ''
        ? deepseek.baseURL.trim().replace(/\/+$/, '')
        : DEFAULT_OPTIONS.deepseek.baseURL,
    },
    commandcode: {
      enabled: commandcode.enabled !== false,
      mode: ['auto', 'service', 'command', 'http'].includes(commandcode.mode)
        ? commandcode.mode
        : DEFAULT_OPTIONS.commandcode.mode,
      keyRefs: Array.isArray(commandcode.keyRefs)
        ? commandcode.keyRefs.filter((ref) => typeof ref === 'string' && ref.trim() !== '').map((ref) => ref.trim())
        : DEFAULT_OPTIONS.commandcode.keyRefs,
      apiBase: typeof commandcode.apiBase === 'string' && commandcode.apiBase.trim() !== ''
        ? commandcode.apiBase.trim().replace(/\/+$/, '')
        : DEFAULT_OPTIONS.commandcode.apiBase,
      command: typeof commandcode.command === 'string' ? commandcode.command.trim() : '',
      timeoutMs: Math.max(1_000, finite(commandcode.timeoutMs) ?? DEFAULT_OPTIONS.commandcode.timeoutMs),
    },
    peak: {
      utcHourRanges: clampRanges(peak.utcHourRanges),
      weekdaysOnly: peak.weekdaysOnly !== false,
    },
  }
}

// ---- peak / off-peak schedule -------------------------------------------

/**
 * Whether `now` falls inside a peak-pricing window.
 *
 * The schedule is expressed in UTC hours so the Host and the browser agree
 * without any time-zone database, and peak rates apply Monday-Friday only:
 * a weekend timestamp is off-peak even inside a listed range.
 */
export function isPeakAt(now, peak = DEFAULT_OPTIONS.peak) {
  const ranges = clampRanges(peak.utcHourRanges)
  const date = new Date(now)
  const day = date.getUTCDay()
  if (peak.weekdaysOnly !== false && (day === 0 || day === 6)) return false
  const hour = date.getUTCHours()
  return ranges.some(([start, end]) => hour >= start && hour < end)
}

/** The next instant the peak/off-peak answer flips, or 0 when unknown. */
export function nextPeakBoundary(now, peak = DEFAULT_OPTIONS.peak) {
  const state = isPeakAt(now, peak)
  const start = Math.floor(now / 3_600_000) * 3_600_000
  for (let step = 1; step <= 24 * 8; step += 1) {
    const at = start + step * 3_600_000
    if (isPeakAt(at, peak) !== state) return at
  }
  return 0
}

// ---- quota windows -------------------------------------------------------

/** One `used / cap` window, or null when the source reported none. */
export function windowView(raw) {
  if (!isRecord(raw)) return null
  const used = Math.max(0, finite(raw.used) ?? 0)
  const cap = Math.max(0, finite(raw.cap) ?? 0)
  const resetAt = Math.max(0, finite(raw.resetAt) ?? 0)
  return {
    used,
    cap,
    resetAt,
    exceeded: raw.exceeded === true,
    percent: cap > 0 ? Math.round((used / cap) * 100) : null,
  }
}

/**
 * The monthly window is derived, not reported: the plan states the monthly
 * allowance and the credits endpoint states what is left of it. An absent
 * balance means "not reported" (unlimited plan or a failed endpoint) and must
 * not collapse into a confident 100% used.
 */
export function monthlyView(plan, credits) {
  const limit = isRecord(plan) ? finite(plan.monthlyCredits) : null
  const remaining = isRecord(credits) ? finite(credits.monthlyCredits) : null
  const purchased = isRecord(credits) ? finite(credits.purchasedCredits) : null
  const free = isRecord(credits) ? finite(credits.freeCredits) : null
  if (limit === null && remaining === null) return null
  const known = limit !== null && limit > 0 && remaining !== null
  const used = known ? Math.max(0, limit - remaining) : null
  return {
    known,
    limit,
    remaining,
    purchased,
    free,
    used,
    percent: known ? Math.round((used / limit) * 100) : null,
    periodStart: isRecord(plan) ? finite(plan.currentPeriodStart) : null,
    periodEnd: isRecord(plan) ? finite(plan.currentPeriodEnd) : null,
  }
}

function normalizePlan(raw) {
  if (!isRecord(raw)) return null
  return {
    id: typeof raw.planId === 'string' ? raw.planId : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    status: typeof raw.status === 'string' ? raw.status : '',
    monthlyCredits: finite(raw.monthlyCredits),
    periodStart: finite(raw.currentPeriodStart),
    periodEnd: finite(raw.currentPeriodEnd),
  }
}

function normalizeUsage(raw) {
  if (!isRecord(raw)) return null
  return {
    requests: finite(raw.totalCount),
    completed: finite(raw.completedCount),
    failed: finite(raw.failedCount),
    tokensIn: finite(raw.totalTokensIn),
    tokensOut: finite(raw.totalTokensOut),
    cost: finite(raw.totalCost),
    credits: finite(raw.totalCredits),
    successRate: finite(raw.successRate),
    periodStart: finite(raw.periodStart),
    basis: typeof raw.periodBasis === 'string' ? raw.periodBasis : '',
  }
}

function normalizeCredits(raw) {
  if (!isRecord(raw)) return { fiveHour: null, weekly: null, base: null }
  // The provider defaults an unreported scalar to 0 and flags it with
  // `*Reported: false`; keep that distinction so an omitted balance never
  // turns into a confident "100% used".
  const reported = (flag, value) => (raw[flag] === false ? null : finite(value))
  return {
    fiveHour: windowView(raw.fiveHour),
    weekly: windowView(raw.weekly),
    base: {
      monthly: reported('monthlyReported', raw.monthlyCredits),
      purchased: reported('purchasedReported', raw.purchasedCredits),
      free: reported('freeReported', raw.freeCredits),
    },
  }
}

/**
 * Fold one provider-style report (`{ failures, blocked, account, usage,
 * credits, plan }`) plus its account envelope into the strip's contract.
 */
export function normalizeProviderReport(entry, source) {
  const envelope = isRecord(entry) ? entry : {}
  const report = isRecord(envelope.report) ? envelope.report : isRecord(entry) ? entry : {}
  const plan = normalizePlan(report.plan)
  const credits = normalizeCredits(report.credits)
  const account = isRecord(report.account)
    ? {
        id: typeof report.account.id === 'string' ? report.account.id : '',
        name: typeof report.account.name === 'string' ? report.account.name : '',
        userName: typeof report.account.userName === 'string' ? report.account.userName : '',
      }
    : null
  const monthlyInput = credits.base === null
    ? null
    : {
        monthlyCredits: credits.base.monthly,
        purchasedCredits: credits.base.purchased,
        freeCredits: credits.base.free,
      }
  return {
    state: typeof report.blocked === 'string' ? 'blocked' : 'ok',
    source,
    blocked: typeof report.blocked === 'string' ? report.blocked : null,
    label: typeof envelope.label === 'string' ? envelope.label : '',
    accountId: typeof envelope.id === 'string' ? envelope.id : '',
    active: envelope.active === true,
    cooldownUntil: finite(envelope.cooldownUntil) ?? 0,
    account,
    plan,
    windows: { fiveHour: credits.fiveHour, weekly: credits.weekly },
    monthly: monthlyView(plan, monthlyInput),
    credits: credits.base,
    usage: normalizeUsage(report.usage),
    failures: Array.isArray(report.failures) ? report.failures.filter((item) => typeof item === 'string') : [],
  }
}

/** Pick the serving account out of a `{ accounts: [...] }` provider payload. */
export function pickAccount(payload) {
  const accounts = isRecord(payload) && Array.isArray(payload.accounts) ? payload.accounts : []
  if (accounts.length === 0) return null
  return accounts.find((entry) => isRecord(entry) && entry.active === true) ?? accounts[0]
}

/** Pull the first JSON object out of a command's stdout. */
export function extractJson(text) {
  if (typeof text !== 'string') throw new Error('command printed nothing')
  const trimmed = text.trim()
  if (trimmed === '') throw new Error('command printed nothing')
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('command output is not JSON')
    return JSON.parse(trimmed.slice(start, end + 1))
  }
}

/**
 * Accept the three shapes a usage command may print: our normalized contract,
 * a provider-style report, or a `{ accounts: [...] }` payload.
 */
export function normalizeCommandOutput(json) {
  const root = isRecord(json) ? json : {}
  const candidate = isRecord(root.result) ? root.result : isRecord(root.value) ? root.value : root
  if (Array.isArray(candidate.accounts)) {
    const entry = pickAccount(candidate)
    if (entry === null) throw new Error('command output listed no accounts')
    return normalizeProviderReport(entry, 'command')
  }
  if (isRecord(candidate.report)) return normalizeProviderReport(candidate, 'command')
  if (isRecord(candidate.credits) || isRecord(candidate.plan) || isRecord(candidate.usage)) {
    return normalizeProviderReport(candidate, 'command')
  }
  if (isRecord(candidate.windows) || isRecord(candidate.fiveHour) || isRecord(candidate.monthly)) {
    const windows = isRecord(candidate.windows) ? candidate.windows : candidate
    const plan = normalizePlan(candidate.plan)
    return {
      state: 'ok',
      source: 'command',
      blocked: null,
      label: typeof candidate.label === 'string' ? candidate.label : '',
      accountId: '',
      active: true,
      cooldownUntil: 0,
      account: null,
      plan,
      windows: {
        fiveHour: windowView(windows.fiveHour),
        weekly: windowView(windows.weekly),
      },
      monthly: isRecord(candidate.monthly)
        ? {
            known: candidate.monthly.known === true,
            limit: finite(candidate.monthly.limit),
            remaining: finite(candidate.monthly.remaining),
            purchased: finite(candidate.monthly.purchased),
            free: finite(candidate.monthly.free),
            used: finite(candidate.monthly.used),
            percent: finite(candidate.monthly.percent),
            periodStart: finite(candidate.monthly.periodStart),
            periodEnd: finite(candidate.monthly.periodEnd),
          }
        : null,
      credits: isRecord(candidate.credits)
        ? {
            monthly: finite(candidate.credits.monthly),
            purchased: finite(candidate.credits.purchased),
            free: finite(candidate.credits.free),
          }
        : null,
      usage: normalizeUsage(candidate.usage),
      failures: [],
    }
  }
  throw new Error('command output has no usage fields')
}

// ---- credential and HTTP plumbing ---------------------------------------

/** Resolve a reference through the credentials service, then the process env. */
async function resolveCredential(ctx, ref) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (credentials !== undefined && typeof credentials.resolve === 'function') {
    try {
      const resolved = await credentials.resolve(ref)
      if (isRecord(resolved) && typeof resolved.value === 'string' && resolved.value.trim() !== '') {
        return resolved.value
      }
    } catch {
      // An unavailable provider is not fatal: fall through to the environment.
    }
  }
  const fromEnv = process.env[ref]
  return typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv : undefined
}

async function firstCredential(ctx, refs) {
  for (const ref of refs) {
    const value = await resolveCredential(ctx, ref)
    if (value !== undefined) return { ref, value }
  }
  return null
}

async function getJson(url, headers, timeoutMs) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`)
    error.status = response.status
    throw error
  }
  return await response.json()
}

/** Reject after `ms` without cancelling the underlying work (it may still
 * finish and be cached by its owner); only the waiter gives up. */
function withTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function stripProviderPath(apiBase) {
  return apiBase.replace(/\/provider\/v1\/?$/, '').replace(/\/+$/, '')
}

// ---- source readers ------------------------------------------------------

/** DeepSeek's official balance endpoint, one entry per currency. */
export async function readDeepSeek(ctx, options) {
  const ref = options.deepseek.keyRef
  const key = await resolveCredential(ctx, ref)
  if (key === undefined) return { state: 'unconfigured', keyRef: ref }
  try {
    const body = await getJson(
      `${options.deepseek.baseURL}/user/balance`,
      { accept: 'application/json', authorization: `Bearer ${key}` },
      options.requestTimeoutMs,
    )
    const rows = Array.isArray(body.balance_infos) ? body.balance_infos : []
    return {
      state: 'ok',
      keyRef: ref,
      isAvailable: body.is_available !== false,
      balances: rows.map((row) => ({
        currency: typeof row.currency === 'string' ? row.currency : '',
        total: finite(row.total_balance),
        granted: finite(row.granted_balance),
        toppedUp: finite(row.topped_up_balance),
      })),
    }
  } catch (error) {
    const status = isRecord(error) || typeof error === 'object' ? error.status : undefined
    if (status === 401 || status === 403) return { state: 'invalid-key', keyRef: ref, status }
    return { state: 'error', keyRef: ref, status: status ?? null, error: messageOf(error) }
  }
}

/** The provider plugin's own Host service: the preferred Command Code path. */
export async function readCommandCodeService(ctx, options = DEFAULT_OPTIONS) {
  const service = typeof ctx.get === 'function' ? ctx.get('commandcodeUsage') : undefined
  if (service === undefined || service === null || typeof service.report !== 'function') {
    throw new Error('command provider service is not available')
  }
  const payload = await withTimeout(service.report(), options.commandcode.timeoutMs, 'command provider')
  const entry = pickAccount(payload)
  if (entry === null) throw new Error('command provider returned no accounts')
  const normalized = normalizeProviderReport(entry, 'provider')
  normalized.provider = 'commandcode'
  return normalized
}

/** A user-configured command that prints usage JSON on stdout. */
export async function readCommandCodeCommand(ctx, options) {
  const command = options.commandcode.command
  if (command === '') throw new Error('no usage command configured')
  const stdout = await new Promise((resolve, reject) => {
    const [file, args] = process.platform === 'win32'
      ? ['cmd.exe', ['/d', '/s', '/c', command]]
      : ['/bin/sh', ['-lc', command]]
    execFile(file, args, {
      timeout: options.commandcode.timeoutMs,
      maxBuffer: 1024 * 1024,
      env: process.env,
    }, (error, out) => {
      if (error !== null && error !== undefined) {
        reject(new Error(`${command}: ${messageOf(error)}`))
        return
      }
      resolve(out)
    })
  })
  return normalizeCommandOutput(extractJson(stdout))
}

/** Direct billing HTTP, used when no provider service or command answers. */
export async function readCommandCodeHttp(ctx, options) {
  const credential = await firstCredential(ctx, options.commandcode.keyRefs)
  if (credential === null) {
    return { state: 'unconfigured', keyRefs: options.commandcode.keyRefs, source: 'http' }
  }
  const base = stripProviderPath(options.commandcode.apiBase)
  const headers = {
    accept: 'application/json',
    authorization: `Bearer ${credential.value}`,
    'x-cli-environment': 'production',
  }
  const whoami = await getJson(`${base}/alpha/whoami`, headers, options.commandcode.timeoutMs).catch(() => undefined)
  const account = isRecord(whoami) && isRecord(whoami.user)
    ? {
        id: typeof whoami.user.id === 'string' ? whoami.user.id : '',
        name: typeof whoami.user.name === 'string' ? whoami.user.name : '',
        userName: typeof whoami.user.userName === 'string' ? whoami.user.userName : '',
      }
    : null
  const orgId = isRecord(whoami) && isRecord(whoami.org) && typeof whoami.org.id === 'string'
    ? whoami.org.id
    : ''
  const scoped = (path) => (orgId === '' ? path : `${path}?orgId=${encodeURIComponent(orgId)}`)
  let rejected = null
  const tolerate = (error) => {
    if (isRecord(error) && (error.status === 401 || error.status === 403)) rejected = error.status
    return undefined
  }
  const [credits, subscription] = await Promise.all([
    getJson(`${base}${scoped('/alpha/billing/credits')}`, headers, options.commandcode.timeoutMs).catch(tolerate),
    getJson(`${base}${scoped('/alpha/billing/subscriptions')}`, headers, options.commandcode.timeoutMs).catch(tolerate),
  ])
  if (rejected !== null) {
    // The endpoint answered and refuses the key: say so instead of blaming the
    // network, so the popover can point at the credential.
    return {
      state: 'blocked',
      blocked: 'invalid-key',
      source: 'http',
      keyRef: credential.ref,
      failures: [`/alpha/billing: HTTP ${rejected}`],
    }
  }
  if (credits === undefined && subscription === undefined) {
    throw new Error('billing endpoints did not answer')
  }
  const subscriptionData = isRecord(subscription) && isRecord(subscription.data) ? subscription.data : {}
  const creditsData = isRecord(credits) && isRecord(credits.credits) ? credits.credits : {}
  const planId = typeof subscriptionData.planId === 'string'
    ? subscriptionData.planId
    : typeof creditsData.planId === 'string' ? creditsData.planId : ''
  const plan = planId === '' && subscription === undefined
    ? null
    : {
        planId,
        name: planId,
        status: typeof subscriptionData.status === 'string' ? subscriptionData.status : '',
        // The monthly allowance lives in the provider's plan table; this
        // fallback reports the remaining credits without inventing a limit.
        monthlyCredits: null,
        currentPeriodStart: finite(subscriptionData.currentPeriodStart) ?? undefined,
        currentPeriodEnd: finite(subscriptionData.currentPeriodEnd) ?? undefined,
      }
  const rawWindows = isRecord(credits) && isRecord(credits.windowLimits) ? credits.windowLimits : {}
  const report = {
    failures: [],
    account: account === null ? undefined : { id: account.id, name: account.name, userName: account.userName },
    credits: {
      monthlyCredits: finite(creditsData.monthlyCredits),
      purchasedCredits: finite(creditsData.purchasedCredits),
      freeCredits: finite(creditsData.freeCredits),
      fiveHour: rawWindows.fiveHour,
      weekly: rawWindows.weekly,
    },
    plan: plan === null ? undefined : plan,
  }
  const normalized = normalizeProviderReport(report, 'http')
  normalized.provider = 'commandcode'
  normalized.keyRef = credential.ref
  return normalized
}

/** Try the enabled acquisition paths in order and report which one answered. */
export async function readCommandCode(ctx, options) {
  const mode = options.commandcode.mode
  const failures = []
  const runners = []
  if (mode === 'auto' || mode === 'service') {
    runners.push(['service', () => readCommandCodeService(ctx, options)])
  }
  if ((mode === 'auto' && options.commandcode.command !== '') || mode === 'command') {
    runners.push(['command', () => readCommandCodeCommand(ctx, options)])
  }
  if (mode === 'auto' || mode === 'http') {
    runners.push(['http', () => readCommandCodeHttp(ctx, options)])
  }
  for (const [name, run] of runners) {
    try {
      const result = await run()
      if (result.state === 'unconfigured') {
        failures.push(`${name}: unconfigured`)
        continue
      }
      if (result.state === 'blocked') {
        // The source answered, it just reports a rejected key: return it so
        // the popover can say why instead of looking like a network failure.
        return { ...result, failures: [...failures, ...result.failures] }
      }
      return { ...result, failures: [...failures, ...result.failures] }
    } catch (error) {
      failures.push(`${name}: ${messageOf(error)}`)
    }
  }
  return { state: 'unavailable', source: null, failures }
}

// ---- caching and the route ----------------------------------------------

function createCache(ttlMs) {
  let value
  let at = 0
  let inflight = null
  /** A forced refresh never re-asks the same upstream within this window. */
  const FLOOR_MS = 5_000
  return {
    get age() {
      return value === undefined ? -1 : Date.now() - at
    },
    async read(load, force) {
      const age = value === undefined ? -1 : Date.now() - at
      if (!force && age >= 0 && age < ttlMs) return value
      if (force && age >= 0 && age < FLOOR_MS) return value
      if (inflight !== null) return inflight
      inflight = (async () => {
        try {
          const next = await load()
          value = next
          at = Date.now()
          return next
        } finally {
          inflight = null
        }
      })()
      return inflight
    },
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => {
      chunks.push(chunk)
      if (chunks.reduce((size, part) => size + part.length, 0) > 64 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

export const name = 'dsh-usage-meter'
export const inject = ['webServer']

export function apply(ctx, config = {}) {
  const options = normalizeOptions(config)
  const deepseekCache = createCache(options.refreshMs)
  const commandCodeCache = createCache(options.refreshMs)

  async function buildReport(force) {
    const now = Date.now()
    const [deepseek, commandcode] = await Promise.all([
      options.deepseek.enabled
        ? deepseekCache.read(() => readDeepSeek(ctx, options), force)
        : Promise.resolve(null),
      options.commandcode.enabled
        ? commandCodeCache.read(() => readCommandCode(ctx, options), force)
        : Promise.resolve(null),
    ])
    return {
      now,
      refreshMs: options.refreshMs,
      peak: {
        utcHourRanges: options.peak.utcHourRanges,
        weekdaysOnly: options.peak.weekdaysOnly,
        state: isPeakAt(now, options.peak) ? 'peak' : 'off-peak',
        transitionAt: nextPeakBoundary(now, options.peak),
      },
      deepseek,
      commandcode,
      sources: {
        deepseek: options.deepseek.enabled,
        commandcode: options.commandcode.enabled,
      },
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'POST only' })
        return
      }
      const body = await readJsonBody(req)
      const action = typeof body.action === 'string' ? body.action : 'report'
      if (action !== 'report') {
        sendJson(res, 400, { ok: false, error: `unknown action '${action}'` })
        return
      }
      // A manual refresh is honoured per source; the cache applies its own
      // floor so one click never becomes a burst of upstream requests.
      const force = body.force === true
      try {
        sendJson(res, 200, { ok: true, value: await buildReport(force) })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: messageOf(error) })
      }
    },
  }), 'dsh-usage-meter: /api-usage-meter route')
}
