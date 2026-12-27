import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clientSource = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

function createReactHarness() {
  let states = []
  let effects = []
  let hookIndex = 0
  let currentComponent = null
  let currentTree = null
  let mounted = false

  function createElement(type, props, ...children) {
    const flat = []
    const push = (item) => {
      if (Array.isArray(item)) {
        for (const child of item) push(child)
      } else if (item !== null && item !== undefined && item !== false && item !== true) {
        flat.push(item)
      }
    }
    for (const child of children) push(child)
    return { type, props: props || {}, children: flat }
  }

  function useState(initial) {
    const idx = hookIndex++
    if (!(idx in states)) {
      states[idx] = typeof initial === 'function' ? initial() : initial
    }
    const setState = (next) => {
      const value = typeof next === 'function' ? next(states[idx]) : next
      if (!Object.is(states[idx], value)) {
        states[idx] = value
        if (mounted) render()
      }
    }
    return [states[idx], setState]
  }

  function useEffect(effect, deps) {
    const idx = hookIndex++
    effects.push({ idx, effect, deps })
  }

  const React = { createElement, useState, useEffect }
  const cleanups = new Map()

  function render() {
    hookIndex = 0
    const pendingEffects = []
    effects = pendingEffects
    currentTree = currentComponent()
    for (const item of pendingEffects) {
      const prev = cleanups.get(item.idx)
      if (!prev || item.deps === undefined) {
        if (prev && prev.cleanup) prev.cleanup()
        const cleanup = item.effect()
        cleanups.set(item.idx, { deps: item.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined })
      }
    }
    return currentTree
  }

  function mount(Component) {
    states = []
    cleanups.clear()
    currentComponent = Component
    mounted = true
    return render()
  }

  function unmount() {
    mounted = false
    for (const entry of cleanups.values()) {
      if (entry.cleanup) entry.cleanup()
    }
    cleanups.clear()
  }

  function getTree() {
    return currentTree
  }

  return { React, mount, unmount, getTree }
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children || []).map(textOf).join('')
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findAll(child, predicate, out)
  return out
}

function findButton(tree, labelPrefix) {
  return findAll(tree, n => n.type === 'button' && textOf(n).startsWith(labelPrefix))[0]
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush() {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve()
  }
}

function loadPlugin(pluginManager, options = {}) {
  let loadedModule = null
  const harness = createReactHarness()

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loadedModule = mod
        },
      },
    },
    console,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(loadedModule, 'module should register with __ModuleLoader__')
  assert.equal(loadedModule.id, 'dsh-plugin-batch-updater')

  const plugin = loadedModule.factory((id) => {
    if (id === 'react') return harness.React
    throw new Error(`Unexpected require: ${id}`)
  })

  const dictionaries = {}
  let registeredSlot = null

  const ctx = {
    effect(fn) {
      fn()
    },
    locale: {
      register(ns, dict) {
        dictionaries[ns] = dict
        return () => {}
      },
      bind(ns) {
        return (key, params = {}) => {
          const template = dictionaries[ns].en[key]
          assert.ok(template !== undefined, `Missing translation key: ${key}`)
          return template.replace(/\{(\w+)\}/g, (_, k) => (k in params ? params[k] : `{${k}}`))
        }
      },
      resolveText(value) {
        if (options.resolveText) return options.resolveText(value)
        if (typeof value === 'string') return value
        if (value && typeof value === 'object' && typeof value.en === 'string') return value.en
        return String(value)
      },
    },
    slots: {
      inject(_slot, fn) {
        fn()
      },
      register(meta, Component) {
        registeredSlot = { meta, Component }
        return () => {}
      },
    },
    remote: { pluginManager },
  }

  plugin.apply(ctx)
  assert.ok(registeredSlot, 'slot should be registered')
  assert.equal(registeredSlot.meta.id, 'plugin-update-all')
  assert.equal(registeredSlot.meta.name, 'plugins.tab')
  assert.equal(registeredSlot.meta.label(), 'Updates')

  return { harness, Section: registeredSlot.Component, dictionaries }
}

test('candidate filtering and non-registry bundle count', async () => {
  const { harness, Section } = loadPlugin({
    async listBundles() {
      return {
        ok: true,
        value: [
          { name: 'pkg-eligible', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0', meta: { title: { en: 'Eligible Plugin' } } },
          { name: 'pkg-same-ver', installed: true, availability: 'profile', removable: true, update: 'registry', version: '2.0.0' },
          { name: 'pkg-git', installed: true, availability: 'profile', removable: true, update: 'git', version: '0.1.0' },
          { name: 'pkg-local', installed: true, availability: 'profile', removable: true, update: 'local', version: '0.1.0' },
          { name: 'pkg-builtin', installed: true, availability: 'system', removable: false, update: 'registry', version: '1.0.0' },
        ],
      }
    },
    async listVersions(name) {
      if (name === 'pkg-eligible') {
        return {
          ok: true,
          value: {
            status: 'listed',
            registry: 'https://registry.npmjs.org',
            versions: [
              { version: '3.0.0-beta.1', bundle: true, prerelease: true },
              { version: '2.5.0', bundle: true, deprecated: 'old' },
              { version: '2.4.0', bundle: true, incompatible: 'dsh' },
              { version: '2.3.0', bundle: false },
              { version: '1.2.0', bundle: true },
            ],
          },
        }
      }
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'https://registry.npmjs.org',
          versions: [{ version: '2.0.0', bundle: true }],
        },
      }
    },
    async updateBundle() {
      throw new Error('should not be called')
    },
  })

  harness.mount(Section)
  await flush()
  const tree = harness.getTree()

  const rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows.length, 1)
  assert.match(textOf(rows[0]), /Eligible Plugin/)
  assert.match(textOf(rows[0]), /1\.0\.0→1\.2\.0/)

  const footer = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-footer')[0]
  assert.equal(textOf(footer), '2 plugin(s) installed from Git or a local directory are not part of a bulk update.')
})

test('mapLimit bounds concurrency and isolates partial listVersions rejections', async () => {
  let inFlight = 0
  let maxInFlight = 0

  const bundles = Array.from({ length: 7 }, (_, i) => ({
    name: `pkg-${i}`,
    installed: true,
    availability: 'profile',
    removable: true,
    update: 'registry',
    version: '1.0.0',
  }))

  const { harness, Section } = loadPlugin({
    async listBundles() {
      return { ok: true, value: bundles }
    },
    async listVersions(name) {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Promise.resolve()
      inFlight -= 1
      if (name === 'pkg-1') throw new Error('network timeout')
      if (name === 'pkg-2') return { ok: false, error: { message: '404 Not Found' } }
      if (name === 'pkg-3') return { ok: true, value: { status: 'unreachable' } }
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'https://registry.npmjs.org',
          versions: [{ version: '1.0.0', bundle: true }],
        },
      }
    },
    async updateBundle() {
      throw new Error('should not be called')
    },
  })

  harness.mount(Section)
  await flush()
  const tree = harness.getTree()

  assert.ok(maxInFlight <= 4 && maxInFlight >= 2, `expected bounded concurrency <= 4, got ${maxInFlight}`)

  const summary = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-summary')[0]
  assert.equal(textOf(summary), 'Checked updates; 3 version check(s) failed')

  const emptyTitle = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-empty-title')[0]
  assert.equal(textOf(emptyTitle), 'Checked updates; 3 version check(s) failed')

  const details = findAll(tree, n => n.type === 'details')[0]
  assert.ok(details, 'failed checks details should be rendered')
  assert.match(textOf(details), /pkg-1: network timeout/)
  assert.match(textOf(details), /pkg-2: 404 Not Found/)
  assert.match(textOf(details), /pkg-3: unreachable/)
})

test('selective checkbox updates, self-update ordering, retry keeps restartNote, and tab switch persists state', async () => {
  const updateCalls = []
  let failOnce = true
  let listBundlesCount = 0

  const { harness, Section } = loadPlugin({
    async listBundles() {
      listBundlesCount += 1
      return {
        ok: true,
        value: [
          { name: 'dsh-plugin-batch-updater', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-restart', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-flaky', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-skip', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
        ],
      }
    },
    async listVersions() {
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'https://registry.npmjs.org',
          versions: [{ version: '1.1.0', bundle: true }],
        },
      }
    },
    async updateBundle(name) {
      updateCalls.push(name)
      if (name === 'pkg-restart') {
        return { ok: true, value: { result: { application: 'restart-required' } } }
      }
      if (name === 'pkg-flaky' && failOnce) {
        failOnce = false
        return {
          ok: true,
          value: {
            result: { application: 'failed', error: { diagnostic: 'checksum mismatch' } },
            restore: { application: 'applied' },
          },
        }
      }
      return { ok: true, value: { result: { application: 'applied' } } }
    },
  })

  harness.mount(Section)
  await flush()

  // Self-update must be sorted last.
  let rows = findAll(harness.getTree(), n => n.type === 'li' && n.props.className === 'upd-row')
  assert.deepEqual(
    rows.map(r => textOf(findAll(r, n => n.props.className === 'upd-row-name')[0])),
    ['pkg-restart', 'pkg-flaky', 'pkg-skip', 'dsh-plugin-batch-updater'],
  )

  // Uncheck pkg-skip.
  const skipCheckbox = findAll(rows[2], n => n.type === 'input')[0]
  skipCheckbox.props.onChange()
  await flush()

  const selectedBtn = findButton(harness.getTree(), 'Update selected (3)')
  assert.ok(selectedBtn, 'primary button should show selected count')

  // Select all restores 4/4 -> Deselect all -> primary button disabled -> Select all restores all 4.
  findButton(harness.getTree(), 'Select all').props.onClick()
  await flush()
  assert.equal(findButton(harness.getTree(), 'Update all (4)').props.disabled, false)

  findButton(harness.getTree(), 'Deselect all').props.onClick()
  await flush()
  assert.equal(findButton(harness.getTree(), 'Update selected (0)').props.disabled, true)

  findButton(harness.getTree(), 'Select all').props.onClick()
  await flush()
  assert.equal(findButton(harness.getTree(), 'Update all (4)').props.disabled, false)

  // Uncheck pkg-skip again for selective update.
  rows = findAll(harness.getTree(), n => n.type === 'li' && n.props.className === 'upd-row')
  findAll(rows[2], n => n.type === 'input')[0].props.onChange()
  await flush()

  // Run selective update.
  findButton(harness.getTree(), 'Update selected (3)').props.onClick()
  await flush()

  assert.deepEqual(updateCalls, ['pkg-restart', 'pkg-flaky', 'dsh-plugin-batch-updater'])

  // Check statuses and error restoration text.
  let tree = harness.getTree()
  rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows[0].props['data-status'], 'restart')
  assert.equal(rows[1].props['data-status'], 'failed')
  assert.match(textOf(rows[1]), /checksum mismatch \(the previous version was restored\)/)
  assert.equal(rows[2].props['data-status'], 'pending')
  assert.equal(rows[3].props['data-status'], 'done')

  let notes = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-note')
  assert.equal(textOf(notes[0]), 'These updates change host code; restart DSH to apply them.')

  // Retry failed pkg-flaky and verify restartNote is still visible afterwards!
  const retryBtn = findButton(rows[1], 'Retry')
  assert.ok(retryBtn)
  retryBtn.props.onClick()
  await flush()

  tree = harness.getTree()
  rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows[1].props['data-status'], 'done')
  notes = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-note')
  assert.equal(textOf(notes[0]), 'These updates change host code; restart DSH to apply them.')

  // Tab switch unmount & remount preserves state without re-checking.
  harness.unmount()
  harness.mount(Section)
  await flush()
  assert.equal(listBundlesCount, 1)
  const remountRows = findAll(harness.getTree(), n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(remountRows[0].props['data-status'], 'restart')
})

test('stop button halts queue after active install finishes', async () => {
  const firstUpdate = deferred()
  const calls = []

  const { harness, Section } = loadPlugin({
    async listBundles() {
      return {
        ok: true,
        value: [
          { name: 'pkg-1', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-2', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
        ],
      }
    },
    async listVersions() {
      return {
        ok: true,
        value: { status: 'listed', registry: 'https://registry.npmjs.org', versions: [{ version: '1.1.0', bundle: true }] },
      }
    },
    async updateBundle(name) {
      calls.push(name)
      if (name === 'pkg-1') return firstUpdate.promise
      return { ok: true, value: { result: { application: 'applied' } } }
    },
  })

  harness.mount(Section)
  await flush()

  findButton(harness.getTree(), 'Update all (2)').props.onClick()
  await flush()

  const stopBtn = findButton(harness.getTree(), 'Stop')
  assert.ok(stopBtn)
  stopBtn.props.onClick()
  await flush()

  assert.ok(findButton(harness.getTree(), 'Stopping…').props.disabled)

  firstUpdate.resolve({ ok: true, value: { result: { application: 'overridden' } } })
  await flush()

  assert.deepEqual(calls, ['pkg-1'])
  const tree = harness.getTree()
  const summary = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-summary')[0]
  assert.equal(textOf(summary), 'Stopped: 1 updated, 0 need a restart, 0 failed')
  const rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows[0].props['data-status'], 'done')
  assert.equal(rows[1].props['data-status'], 'pending')
})

test('all version checks failing shows checksAllFailed state and details', async () => {
  const { harness, Section } = loadPlugin({
    async listBundles() {
      return {
        ok: true,
        value: [
          { name: 'pkg-a', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-b', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
        ],
      }
    },
    async listVersions() {
      return { ok: false, error: { message: 'registry offline' } }
    },
    async updateBundle() {
      throw new Error('should not be called')
    },
  })

  harness.mount(Section)
  await flush()

  const tree = harness.getTree()
  const summary = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-summary')[0]
  assert.equal(textOf(summary), 'Could not check for plugin updates')
  const emptyTitle = findAll(tree, n => n.type === 'p' && n.props.className === 'upd-empty-title')[0]
  assert.equal(textOf(emptyTitle), 'Could not check for plugin updates')
  const details = findAll(tree, n => n.type === 'details')[0]
  assert.match(textOf(details), /pkg-a: registry offline/)
  assert.match(textOf(details), /pkg-b: registry offline/)
})

test('en and zh dictionaries match keys and placeholders, and package/locale JSON files are valid', () => {
  const { dictionaries } = loadPlugin({
    async listBundles() { return { ok: true, value: [] } },
    async listVersions() { return { ok: true, value: { status: 'listed', versions: [] } } },
    async updateBundle() { return { ok: true, value: {} } },
  })

  const { en, zh } = dictionaries.pluginUpdateAll
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())

  const placeholdersOf = str => [...str.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
  for (const key of Object.keys(en)) {
    assert.deepEqual(placeholdersOf(zh[key]), placeholdersOf(en[key]), `placeholder mismatch for key "${key}"`)
  }

  for (const rel of ['package.json', 'locale/en.json', 'locale/zh.json']) {
    const raw = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
    const parsed = JSON.parse(raw)
    assert.equal(typeof parsed, 'object')
  }
})

test('0.3-style gateway rejects the zero-argument listBundles form and the plugin adapts', async () => {
  const callArity = []
  const { harness, Section } = loadPlugin({
    async listBundles(...args) {
      callArity.push(args.length)
      if (args.length === 0) throw new Error('client api: pluginManager/listBundles expected 1 argument(s), got 0')
      return {
        ok: true,
        value: [
          { name: 'pkg-eligible', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0', meta: { title: { en: 'Eligible Plugin' } } },
        ],
      }
    },
    async listVersions() {
      return { ok: true, value: { status: 'listed', registry: 'https://registry.npmjs.org', versions: [{ version: '1.2.0', bundle: true }] } }
    },
    async updateBundle() { throw new Error('should not be called') },
  })

  harness.mount(Section)
  await flush()
  const tree = harness.getTree()

  const rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows.length, 1)
  assert.match(textOf(rows[0]), /Eligible Plugin/)
  // The first load probed the rejected zero-argument form, then the accepted one-argument form.
  assert.deepEqual(callArity, [0, 1])

  // A later check reuses the remembered form instead of probing again.
  findButton(tree, 'Check again').props.onClick()
  await flush()
  assert.deepEqual(callArity, [0, 1, 1])
})

test('listBundles failure shows problem state and recheck recovers', async () => {
  let attempt = 0
  const { harness, Section } = loadPlugin({
    async listBundles() {
      attempt += 1
      if (attempt === 1) return { ok: false, error: { message: 'host rpc down' } }
      if (attempt === 2) throw new Error('transport closed')
      return { ok: true, value: [] }
    },
    async listVersions() { return { ok: true, value: { status: 'listed', versions: [] } } },
    async updateBundle() { throw new Error('should not be called') },
  })

  harness.mount(Section)
  await flush()

  let tree = harness.getTree()
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'host rpc down')
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-empty-title')[0]), 'Could not check for plugin updates')

  // First recheck throws directly.
  findButton(tree, 'Check again').props.onClick()
  await flush()
  tree = harness.getTree()
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'transport closed')

  // Second recheck recovers to up-to-date.
  findButton(tree, 'Check again').props.onClick()
  await flush()
  tree = harness.getTree()
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Everything is up to date')
})

test('classify covers check step, error.code fallback, cancelled, rpc error, rejection, generic failure, and titleOf fallback', async () => {
  const { harness, Section } = loadPlugin({
    async listBundles() {
      return {
        ok: true,
        value: [
          { name: 'pkg-check', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0', meta: { title: 'broken' } },
          { name: 'pkg-cancelled', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-rpc-err', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-reject', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
          { name: 'pkg-generic', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
        ],
      }
    },
    async listVersions() {
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'https://registry.npmjs.org',
          versions: [{ version: '2.0.0', bundle: true }],
        },
      }
    },
    async updateBundle(name) {
      if (name === 'pkg-check') return { ok: true, value: { step: 'check', result: { error: { code: 'E_PEER' } } } }
      if (name === 'pkg-cancelled') return { ok: true, value: { result: { application: 'cancelled' } } }
      if (name === 'pkg-rpc-err') return { ok: false, error: { message: 'rpc timeout' } }
      if (name === 'pkg-reject') throw new Error('socket closed')
      return { ok: true, value: { result: { application: 'failed' } } }
    },
  }, {
    resolveText() {
      throw new Error('locale error')
    },
  })

  harness.mount(Section)
  await flush()

  findButton(harness.getTree(), 'Update all (5)').props.onClick()
  await flush()

  const tree = harness.getTree()
  const rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(rows.length, 5)

  // titleOf falls back to bundle.name when resolveText throws.
  assert.equal(textOf(findAll(rows[0], n => n.props.className === 'upd-row-title')[0]), 'pkg-check')
  assert.equal(textOf(findAll(rows[0], n => n.props.className === 'upd-row-error')[0]), 'E_PEER')
  assert.equal(textOf(findAll(rows[1], n => n.props.className === 'upd-row-error')[0]), 'The update was cancelled')
  assert.equal(textOf(findAll(rows[2], n => n.props.className === 'upd-row-error')[0]), 'rpc timeout')
  assert.equal(textOf(findAll(rows[3], n => n.props.className === 'upd-row-error')[0]), 'socket closed')
  assert.equal(textOf(findAll(rows[4], n => n.props.className === 'upd-row-error')[0]), 'The update failed')
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Finished: 0 updated, 0 need a restart, 5 failed')
})

test('live checking/running progress, aria-busy, reentrancy guards, single-item toolbar, and remaining unchecked row update', async () => {
  const bundlesGate = deferred()
  const v1Gate = deferred()
  const u1Gate = deferred()
  let bundlesCalls = 0
  let updateCalls = []

  const { harness, Section } = loadPlugin({
    async listBundles() {
      bundlesCalls += 1
      return bundlesGate.promise
    },
    async listVersions(name) {
      if (name === 'pkg-1') return v1Gate.promise
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'https://registry.npmjs.org',
          versions: [{ version: '1.1.0', bundle: true }],
        },
      }
    },
    async updateBundle(name) {
      updateCalls.push(name)
      if (name === 'pkg-1') return u1Gate.promise
      return { ok: true, value: { result: { application: 'applied' } } }
    },
  })

  harness.mount(Section)
  await flush()

  // Checking state before listBundles resolves.
  let tree = harness.getTree()
  assert.equal(tree.props['aria-busy'], 'true')
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Checking installed plugins…')
  assert.equal(findButton(tree, 'Check again').props.disabled, true)
  // Reentrant recheck during checking is ignored.
  findButton(tree, 'Check again').props.onClick()
  assert.equal(bundlesCalls, 1)

  bundlesGate.resolve({
    ok: true,
    value: [
      { name: 'pkg-1', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
      { name: 'pkg-2', installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0' },
    ],
  })
  await flush()

  // pkg-2 finishes while pkg-1 is still pending -> progress should show 1/2.
  tree = harness.getTree()
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Checking plugin 1/2…')

  v1Gate.resolve({
    ok: true,
    value: {
      status: 'listed',
      registry: 'https://registry.npmjs.org',
      versions: [{ version: '1.1.0', bundle: true }],
    },
  })
  await flush()

  // Ready with 2 pending items: uncheck pkg-2, start update on pkg-1.
  let rows = findAll(harness.getTree(), n => n.type === 'li' && n.props.className === 'upd-row')
  findAll(rows[1], n => n.type === 'input')[0].props.onChange()
  await flush()
  findButton(harness.getTree(), 'Update selected (1)').props.onClick()
  await flush()

  // While running pkg-1: aria-busy="true", summary "Updating 1/1", note "Installing pkg-1...", checkboxes disabled, recheck ignored.
  tree = harness.getTree()
  assert.equal(tree.props['aria-busy'], 'true')
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Updating 1/1')
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-note')[0]), 'Installing pkg-1; this can take a minute…')
  rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  assert.equal(findAll(rows[1], n => n.type === 'input')[0].props.disabled, true)
  findButton(tree, 'Check again').props.onClick()
  assert.equal(bundlesCalls, 1)

  u1Gate.resolve({ ok: true, value: { result: { application: 'applied' } } })
  await flush()

  // Now only 1 pending item remains (pkg-2, unchecked): Select all / Deselect all button should be hidden!
  tree = harness.getTree()
  assert.equal(tree.props['aria-busy'], 'false')
  assert.equal(findButton(tree, 'Select all'), undefined)
  assert.equal(findButton(tree, 'Deselect all'), undefined)
  assert.equal(findButton(tree, 'Update selected (0)').props.disabled, true)

  // Check remaining pkg-2 and run it.
  rows = findAll(tree, n => n.type === 'li' && n.props.className === 'upd-row')
  findAll(rows[1], n => n.type === 'input')[0].props.onChange()
  await flush()
  findButton(harness.getTree(), 'Update all (1)').props.onClick()
  await flush()

  assert.deepEqual(updateCalls, ['pkg-1', 'pkg-2'])
  tree = harness.getTree()
  assert.equal(textOf(findAll(tree, n => n.props.className === 'upd-summary')[0]), 'Finished: 1 updated, 0 need a restart, 0 failed')
  assert.equal(findButton(tree, 'Update all (0)').props.disabled, true)
})

test('refused version listings show reason, then problem, then status', async () => {
  const { harness, Section } = loadPlugin({
    async listBundles() {
      return {
        ok: true,
        value: ['pkg-reason', 'pkg-problem', 'pkg-status'].map(name => ({
          name, installed: true, availability: 'profile', removable: true, update: 'registry', version: '1.0.0',
        })),
      }
    },
    async listVersions(name) {
      if (name === 'pkg-reason') {
        return { ok: true, value: { status: 'refused', problem: 'network', reason: 'registry offline' } }
      }
      if (name === 'pkg-problem') {
        return { ok: true, value: { status: 'refused', problem: 'unknown' } }
      }
      return { ok: true, value: { status: 'unreachable' } }
    },
    async updateBundle() { throw new Error('should not be called') },
  })

  harness.mount(Section)
  await flush()
  const tree = harness.getTree()

  const details = findAll(tree, n => n.type === 'details')[0]
  assert.ok(details, 'failed checks details should be rendered')
  assert.match(textOf(details), /pkg-reason: registry offline/)
  assert.match(textOf(details), /pkg-problem: unknown/)
  assert.match(textOf(details), /pkg-status: unreachable/)
})
