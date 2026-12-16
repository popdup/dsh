// Wiring checks for the client half: the module loads, apply registers the
// expected slot entry and dictionaries, both dictionaries carry the same keys,
// and every key passed to t() exists in both.
import { test } from 'node:test'
import assert from 'node:assert/strict'

let definition
globalThis.window = {
  __ModuleLoader__: {
    load(def) { definition = def },
  },
}

await import('../client.js')

const ReactStub = {
  createElement: () => null,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
  useCallback: (fn) => fn,
}

const module_ = definition.factory((name) => {
  assert.equal(name, 'react')
  return ReactStub
})

test('client module registers one entry in the composer right slot', () => {
  assert.equal(definition.id, 'dsh-usage-meter')
  assert.deepEqual(module_.inject, ['slots', 'locale'])

  const dictionaries = {}
  const registered = []
  const ctx = {
    effect: (fn) => fn(),
    locale: {
      bind: () => (key) => key,
      register: (ns, locale, dict) => {
        dictionaries[locale] = dict
        return () => {}
      },
    },
    slots: {
      inject: (key, callback) => callback(),
      register: (options, component) => {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  module_.apply(ctx)

  assert.equal(registered.length, 1)
  const { options } = registered[0]
  assert.equal(options.name, 'conversation.input.right')
  assert.equal(options.id, 'usage-meter')
  assert.equal(options.order, 900)
  assert.equal(options.locale, 'usage-meter')

  assert.ok(dictionaries.zh && dictionaries.en, 'both dictionaries registered')
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
})

test('every literal key passed to t() exists in both dictionaries', async () => {
  const fs = await import('node:fs/promises')
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
  const keys = new Set()
  for (const match of source.matchAll(/\bt\('([A-Za-z0-9]+)'/g)) keys.add(match[1])
  // Keys reached through variables: the blocked-reason map and the schedule
  // ternary are spelled as literals in the source too, so pick those up.
  for (const match of source.matchAll(/\?\s*'(peakSchedule)'|:\s*'(peakScheduleDaily)'/g)) {
    keys.add(match[1] ?? match[2])
  }

  const dictionaries = {}
  const ctx = {
    effect: (fn) => fn(),
    locale: {
      bind: () => (key) => key,
      register: (ns, locale, dict) => { dictionaries[locale] = dict; return () => {} },
    },
    slots: { inject: (key, callback) => callback(), register: () => () => {} },
  }
  module_.apply(ctx)

  for (const key of keys) {
    assert.ok(key in dictionaries.zh, `zh dictionary is missing '${key}'`)
    assert.ok(key in dictionaries.en, `en dictionary is missing '${key}'`)
  }
  assert.ok(keys.size > 30, `expected the t() scan to find the copy keys, found ${keys.size}`)
})
