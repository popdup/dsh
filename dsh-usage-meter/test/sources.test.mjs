import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeOptions,
  readCommandCode,
  readCommandCodeCommand,
  readCommandCodeHttp,
  readCommandCodeService,
  readDeepSeek,
} from '../index.js'

const originalFetch = globalThis.fetch

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

/** Route a stubbed fetch by URL fragment; every call is recorded. */
function stubFetch(routes) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    calls.push({ url: target, init })
    for (const [fragment, respond] of routes) {
      if (target.includes(fragment)) return respond(target, init)
    }
    throw new TypeError(`unexpected fetch ${target}`)
  }
  return calls
}

function restoreFetch(t) {
  t.after(() => { globalThis.fetch = originalFetch })
}

function credentialContext(values) {
  return {
    get(name) {
      if (name !== 'credentials') return undefined
      return {
        async resolve(ref) {
          const value = values[ref]
          return value === undefined ? undefined : { value, source: 'test' }
        },
      }
    },
  }
}

const BASE = normalizeOptions({ deepseek: { keyRef: 'DUM_TEST_DEEPSEEK_KEY' } })

test('DeepSeek balance: missing credential stays unconfigured, not an error', async (t) => {
  restoreFetch(t)
  delete process.env.DUM_TEST_DEEPSEEK_KEY
  const result = await readDeepSeek(credentialContext({}), BASE)
  assert.equal(result.state, 'unconfigured')
  assert.equal(result.keyRef, 'DUM_TEST_DEEPSEEK_KEY')
})

test('DeepSeek balance: parses total, granted and topped-up amounts', async (t) => {
  restoreFetch(t)
  const calls = stubFetch([['/user/balance', () => jsonResponse({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '2.11', granted_balance: '0.50', topped_up_balance: '1.61' }],
  })]])
  const result = await readDeepSeek(credentialContext({ DUM_TEST_DEEPSEEK_KEY: 'sk-test' }), BASE)
  assert.equal(result.state, 'ok')
  assert.equal(result.isAvailable, true)
  assert.deepEqual(result.balances[0], { currency: 'CNY', total: 2.11, granted: 0.5, toppedUp: 1.61 })
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test')
})

test('DeepSeek balance: 401 is reported as an invalid key', async (t) => {
  restoreFetch(t)
  stubFetch([['/user/balance', () => jsonResponse({}, 401)]])
  const result = await readDeepSeek(credentialContext({ DUM_TEST_DEEPSEEK_KEY: 'sk-test' }), BASE)
  assert.equal(result.state, 'invalid-key')
  assert.equal(result.status, 401)
})

test('Command Code service: the provider service is the preferred source', async (t) => {
  restoreFetch(t)
  const ctx = {
    get(name) {
      if (name !== 'commandcodeUsage') return undefined
      return {
        async report() {
          return {
            accounts: [{
              id: 'default',
              label: 'Default',
              active: true,
              report: {
                failures: [],
                credits: { fiveHour: { used: 12, cap: 100, exceeded: false, resetAt: 0 } },
                plan: { planId: 'max', name: 'Max', status: 'active', monthlyCredits: 200 },
              },
            }],
          }
        },
      }
    },
  }
  const result = await readCommandCodeService(ctx)
  assert.equal(result.source, 'provider')
  assert.equal(result.windows.fiveHour.percent, 12)
  assert.equal(result.plan.name, 'Max')
})

test('Command Code service: a missing provider service is an error, not empty data', async () => {
  const ctx = { get: () => undefined }
  await assert.rejects(() => readCommandCodeService(ctx), /not available/)
})

test('Command Code HTTP fallback: reads whoami, credits and subscription', async (t) => {
  restoreFetch(t)
  const calls = stubFetch([
    ['/alpha/whoami', () => jsonResponse({ user: { id: 'u1', name: 'Ada', userName: 'ada' }, org: { id: 'org-1' } })],
    ['/alpha/billing/credits', () => jsonResponse({
      credits: { monthlyCredits: 80, purchasedCredits: 5, freeCredits: 2 },
      windowLimits: {
        fiveHour: { used: 40, cap: 100, exceeded: false, resetAt: 1_000 },
        weekly: { used: 95, cap: 100, exceeded: true, resetAt: 2_000 },
      },
    })],
    ['/alpha/billing/subscriptions', () => jsonResponse({
      data: { planId: 'max', status: 'active', currentPeriodEnd: 9_000 },
    })],
  ])
  const options = normalizeOptions({
    commandcode: { keyRefs: ['DUM_TEST_CC_KEY'], apiBase: 'https://api.commandcode.test/provider/v1' },
  })
  const result = await readCommandCodeHttp(credentialContext({ DUM_TEST_CC_KEY: 'cc-key' }), options)
  assert.equal(result.state, 'ok')
  assert.equal(result.source, 'http')
  assert.equal(result.account.userName, 'ada')
  assert.equal(result.windows.weekly.percent, 95)
  assert.equal(result.windows.weekly.exceeded, true)
  assert.equal(result.plan.name, 'max')
  assert.equal(result.monthly.remaining, 80)
  // The provider path suffix is stripped before the /alpha endpoints are built.
  assert.ok(calls.every((call) => !call.url.includes('/provider/v1')))
  assert.ok(calls.some((call) => call.url.includes('orgId=org-1')))
})

test('Command Code HTTP fallback: no credential is unconfigured, not a failure', async (t) => {
  restoreFetch(t)
  const result = await readCommandCodeHttp(credentialContext({}), normalizeOptions({}))
  assert.equal(result.state, 'unconfigured')
  assert.deepEqual(result.keyRefs, ['COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY'])
})

test('Command Code HTTP fallback: 401 becomes a blocked invalid-key answer', async (t) => {
  restoreFetch(t)
  stubFetch([
    ['/alpha/whoami', () => jsonResponse({}, 401)],
    ['/alpha/billing/', () => jsonResponse({}, 401)],
  ])
  const options = normalizeOptions({ commandcode: { keyRefs: ['DUM_TEST_CC_KEY'] } })
  const result = await readCommandCodeHttp(credentialContext({ DUM_TEST_CC_KEY: 'bad' }), options)
  assert.equal(result.state, 'blocked')
  assert.equal(result.blocked, 'invalid-key')
  assert.equal(result.keyRef, 'DUM_TEST_CC_KEY')
})

test('Command Code command: a JSON-printing CLI feeds the same contract', async () => {
  const options = normalizeOptions({
    commandcode: {
      mode: 'command',
      command: 'node -e "process.stdout.write(JSON.stringify({fiveHour:{used:25,cap:100,exceeded:false,resetAt:0},weekly:{used:5,cap:10,exceeded:false,resetAt:0}}))"',
    },
  })
  const result = await readCommandCodeCommand({ get: () => undefined }, options)
  assert.equal(result.source, 'command')
  assert.equal(result.windows.fiveHour.percent, 25)
  assert.equal(result.windows.weekly.percent, 50)
})

test('Command Code command: a command that prints nothing is a failure', async () => {
  const options = normalizeOptions({ commandcode: { mode: 'command', command: 'true' } })
  await assert.rejects(() => readCommandCodeCommand({ get: () => undefined }, options), /printed nothing/)
})

test('Command Code auto mode falls through service -> command', async (t) => {
  restoreFetch(t)
  const ctx = {
    get(name) {
      if (name !== 'commandcodeUsage') return undefined
      return { async report() { throw new Error('upstream down') } }
    },
  }
  const options = normalizeOptions({
    commandcode: {
      mode: 'auto',
      httpFallback: false,
      command: 'node -e "process.stdout.write(JSON.stringify({fiveHour:{used:1,cap:2,exceeded:false,resetAt:0}}))"',
      keyRefs: ['DUM_TEST_CC_KEY'],
    },
  })
  // No HTTP route is stubbed: reaching it would throw and be recorded instead.
  const result = await readCommandCode(ctx, options)
  assert.equal(result.source, 'command')
  assert.equal(result.windows.fiveHour.percent, 50)
  assert.ok(result.failures.some((line) => line.includes('service: upstream down')))
})

test('Command Code reports unavailable when every path fails', async (t) => {
  restoreFetch(t)
  stubFetch([['/alpha/', () => jsonResponse({}, 500)]])
  const options = normalizeOptions({ commandcode: { mode: 'http', keyRefs: ['DUM_TEST_CC_KEY'] } })
  const result = await readCommandCode({ get: () => ({ resolve: async () => ({ value: 'x' }) }) }, options)
  assert.equal(result.state, 'unavailable')
  assert.ok(Array.isArray(result.failures) && result.failures.length > 0)
})
