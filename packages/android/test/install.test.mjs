import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, engine, install, installNative, reset } from './helpers.mjs'

beforeEach(reset)

test('registers nothing on other platforms', async () => {
  engine().os = 'macOS'
  const installation = install()
  assert.equal(installation.nativeVersion, null)
  assert.equal(device.deviceCapabilities.getAdapter('browser-session'), null)
  assert.equal(installation.statuses().back.state, 'unsupported-platform')
  assert.equal(device.leaveApp(), false)
})

test('says what is missing when the add-on is not in the app', async () => {
  install()
  const missing = { code: 'missing-plugin', message: /addons\/vuegodot_android/ }
  await assert.rejects(device.openBrowserSession({ url: 'https://a.test/', redirectPrefix: 'myapp://x' }), missing)
  await assert.rejects(device.getSecureItem('token'), missing)
  // Reading the insets falls back to Godot's values.
  assert.deepEqual(device.readInsets().safeArea, { top: 100, right: 0, bottom: 50, left: 0 })
})

test('reports every feature, and links without a setting as misconfigured', () => {
  installNative()
  engine().settings = {}
  const statuses = install().statuses()
  assert.equal(statuses['secure-storage'].state, 'supported')
  assert.equal(statuses['deep-links'].state, 'export-misconfiguration')
})

test('uninstall removes the adapters and the signal connection', () => {
  const native = installNative()
  const installation = install()
  assert.equal(install(), installation)
  assert.equal(native.events_pending.listeners.length, 1)
  installation.uninstall()
  assert.equal(native.events_pending.listeners.length, 0)
  assert.equal(device.deviceCapabilities.getAdapter('back'), null)
})

test('a failing listener does not cost the events after it, and lost events are reported', (t) => {
  const native = installNative()
  install()
  const errors = t.mock.method(console, 'error', () => {})
  const warnings = t.mock.method(console, 'warn', () => {})
  const urls = []
  device.onOpenUrl(({ url }) => {
    urls.push(url)
    if (url === 'myapp://1') throw new Error('app bug')
  })
  native.drop(3)
  native.push({ type: 'link', url: 'myapp://1' }, { type: 'link', url: 'myapp://2' })
  assert.deepEqual(urls, ['myapp://1', 'myapp://2'])
  assert.equal(errors.mock.callCount(), 1)
  assert.match(String(warnings.mock.calls[0].arguments[0]), /3 native event/)
})
