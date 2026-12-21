import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

test('client loads the model catalog through the supported remote.models API', async () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let registration
  const window = { __ModuleLoader__: { load(value) { registration = value } } }
  const fetch = async () => { throw new Error('offline') }
  vm.runInNewContext(source, { window, fetch, AbortSignal })

  const stateCalls = []
  const React = {
    createElement(type, props, ...children) { return { type, props, children } },
    useState(initial) {
      const entry = { initial, values: [] }
      stateCalls.push(entry)
      return [initial, (value) => entry.values.push(value)]
    },
    useEffect(fn) { fn() },
    useCallback(fn) { return fn },
    useRef(value) { return { current: value } },
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot() },
  }
  const exports = registration.factory((id) => {
    assert.equal(id, 'react')
    return React
  })

  const catalog = {
    groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model' }] }],
  }
  let catalogCalls = 0
  let Component
  const snapshot = { status: 'ready', writable: true, value: {} }
  const scope = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    mutate: async () => true,
  }
  const ctx = {
    slots: {
      inject: (name, fn) => fn(),
      register: (spec, component) => { Component = component; return () => {} },
    },
    configForms: { get: () => scope, whileServed: (namespaces, fn) => fn() },
    effect: (fn) => fn(),
    remote: {
      session: { modelCatalog: () => { throw new Error('removed API must not be called') } },
      models: { catalog: async () => { catalogCalls += 1; return { ok: true, value: catalog } } },
    },
  }

  assert.ok(exports.inject.includes('remote.models'), 'inject must wait for remote.models')
  assert.ok(!exports.inject.includes('remote.session'), 'session no longer provides the model catalog')
  exports.apply(ctx)
  assert.equal(typeof Component, 'function')
  Component({ close: () => {} })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(catalogCalls, 1)
  assert.deepEqual(stateCalls[0].values.at(-1), catalog, 'the catalog response value reaches the settings section')
  assert.deepEqual(stateCalls[2].values, [], 'loading the catalog must not surface an error')
})