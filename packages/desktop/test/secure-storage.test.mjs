// The Keychain adapter is asynchronous: the add-on answers on a later
// main-loop iteration (keychain_result), here a fake that answers after a delay.
import assert from 'node:assert/strict'
import test from 'node:test'
import { installManualScheduler, installNative, resetAll } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const device = await import('@vue-godot/device')

function setup(impl = {}) {
  resetAll()
  const clock = installManualScheduler()
  const native = installNative(impl)
  return { clock, native }
}

test('a Keychain read returns at once and other work runs while the backend waits', async () => {
  const { native } = setup()
  native.keychain.set('App/token', 'abc')
  native.keychainControl.delayMs = 150
  const adapter = desktop.createKeychainSecureStorageAdapter('App')
  let ticks = 0
  const interval = setInterval(() => ticks++, 5)
  const before = performance.now()
  const pending = adapter.getItem('token')
  const callMs = performance.now() - before
  assert.ok(pending instanceof Promise)
  assert.ok(callMs < 20, `getItem took ${callMs} ms before returning`)
  assert.equal(await pending, 'abc')
  clearInterval(interval)
  assert.ok(ticks >= 10, `only ${ticks} timer ticks ran while the request was pending`)
  assert.deepEqual(native.called('keychain_get_async').at(-1), ['keychain_get_async', 'App', 'token'])
  assert.equal(native.listeners('keychain_result'), 0, 'the request disconnects when it settles')
})

test('write, read and delete keep their order through the device API', async () => {
  const { native } = setup()
  native.keychainControl.delayMs = 10
  const unregister = device.registerDeviceCapability(desktop.createKeychainSecureStorageAdapter('App'))
  try {
    await device.setSecureItem('token', 's3cret')
    assert.equal(native.keychain.get('App/token'), 's3cret')
    assert.equal(await device.getSecureItem('token'), 's3cret')
    await device.removeSecureItem('token')
    assert.equal(await device.getSecureItem('token'), null)
  } finally {
    unregister()
  }
})

test('Keychain statuses map to failure reasons', async () => {
  const cases = [
    ['read', -25293, 'denied'],
    ['write', -128, 'cancelled'],
    ['delete', -25308, 'interaction-not-allowed'],
    ['read', -25291, 'failed'],
  ]
  for (const [operation, code, reason] of cases) {
    const { native } = setup()
    native.keychainControl.respond = () => ({ ok: false, error: `status ${code}`, code })
    const adapter = desktop.createKeychainSecureStorageAdapter('App')
    const call =
      operation === 'read' ? adapter.getItem('k') : operation === 'write' ? adapter.setItem('k', 'v') : adapter.removeItem('k')
    await assert.rejects(call, (error) => {
      assert.ok(desktop.isSecureStorageError(error))
      assert.equal(error.name, 'SecureStorageError')
      assert.equal(error.reason, reason)
      assert.equal(error.operation, operation)
      assert.equal(error.status, code)
      assert.match(error.message, new RegExp(`Keychain ${operation} failed \\(${reason}\\): status ${code}`))
      return true
    })
    assert.equal(desktop.keychainFailureReason(code), reason)
  }
})

test('a request with no answer within timeoutMs fails with reason timeout; the late answer is ignored', async () => {
  const { clock, native } = setup()
  native.keychainControl.delayMs = 40
  const adapter = desktop.createKeychainSecureStorageAdapter('App', { timeoutMs: 1_000 })
  const pending = adapter.getItem('token')
  clock.tick(999)
  clock.tick(1)
  await assert.rejects(pending, (error) => {
    assert.equal(error.reason, 'timeout')
    assert.equal(error.operation, 'read')
    assert.equal(error.status, 0)
    assert.match(error.message, /no answer within 1000 ms/)
    return true
  })
  assert.equal(native.listeners('keychain_result'), 0)
  await new Promise((resolve) => setTimeout(resolve, 60)) // the late answer arrives and changes nothing
  assert.equal(clock.timerCount(), 0)
})

test('the timeout timer is cancelled when the answer comes first; timeoutMs 0 sets none', async () => {
  const { clock, native } = setup()
  native.keychainControl.delayMs = 5
  const pending = desktop.createKeychainSecureStorageAdapter('App').getItem('token')
  assert.equal(clock.timerCount(), 1, 'default timeout armed')
  assert.equal(await pending, null)
  assert.equal(clock.timerCount(), 0)
  const unlimited = desktop.createKeychainSecureStorageAdapter('App', { timeoutMs: 0 }).getItem('token')
  assert.equal(clock.timerCount(), 0)
  assert.equal(await unlimited, null)
  assert.equal(desktop.DEFAULT_KEYCHAIN_TIMEOUT_MS, 60_000)
})

test('concurrent requests settle by request id when answers arrive out of order', async () => {
  let next = 0
  const pending = []
  const { native } = setup({
    keychain_get_async: (_service, account) => {
      pending.push([++next, account])
      return next
    },
  })
  const adapter = desktop.createKeychainSecureStorageAdapter('App')
  const first = adapter.getItem('a')
  const second = adapter.getItem('b')
  for (const [id, account] of [...pending].reverse()) {
    native.emit('keychain_result', id, { ok: true, found: true, value: `value-${account}` })
  }
  assert.deepEqual(await Promise.all([first, second]), ['value-a', 'value-b'])
})

test('an answer emitted before the call returns still settles the request', async () => {
  let native
  ;({ native } = setup({
    keychain_get_async: () => {
      native.emit('keychain_result', 7, { ok: true, found: true, value: 'early' })
      return 7
    },
  }))
  assert.equal(await desktop.createKeychainSecureStorageAdapter('App').getItem('k'), 'early')
})

test('a request the add-on cannot start rejects with a capability error', async () => {
  const { native } = setup({ keychain_set_async: () => 0 })
  await assert.rejects(desktop.createKeychainSecureStorageAdapter('App').setItem('k', 'v'), (error) => {
    assert.ok(device.isDeviceCapabilityError(error))
    assert.equal(error.capability, 'secure-storage')
    return true
  })
  assert.equal(native.listeners('keychain_result'), 0)
})

test('installDesktop passes secureStorageTimeoutMs to the adapter', async () => {
  const { clock } = setup({ keychain_get_async: () => 99 }) // never answers
  const installation = desktop.installDesktop({ secureStorageService: 'App', secureStorageTimeoutMs: 500 })
  try {
    const pending = device.getSecureItem('token')
    await new Promise((resolve) => setImmediate(resolve)) // the device API awaits its capability check first
    clock.tick(500)
    await assert.rejects(pending, (error) => error.reason === 'timeout')
  } finally {
    installation.uninstall()
  }
})

test('without the prompt a request that needs one fails with interaction-required; allowed, it runs', async () => {
  const { native } = setup()
  native.keychain.set('App/token', 'abc')
  native.keychainControl.needsPrompt.add('App/token')
  const quiet = desktop.createKeychainSecureStorageAdapter('App', { allowPrompt: false })
  await assert.rejects(quiet.getItem('token'), (error) => {
    assert.ok(desktop.isSecureStorageError(error))
    assert.equal(error.reason, 'interaction-required')
    assert.equal(error.status, -25308)
    return true
  })
  await assert.rejects(quiet.setItem('token', 'new'), (error) => error.reason === 'interaction-required')
  assert.equal(native.keychain.get('App/token'), 'abc', 'nothing was written')
  assert.deepEqual(native.called('keychain_get_async').at(-1), ['keychain_get_async', 'App', 'token', false])
  // The default adapter lets the prompt show (the add-on runs the request again).
  assert.equal(await desktop.createKeychainSecureStorageAdapter('App').getItem('token'), 'abc')
  assert.deepEqual(native.called('keychain_get_async').at(-1), ['keychain_get_async', 'App', 'token'])
})

test('readKeychainWithoutPrompt reports found, not-found or interaction-required', async () => {
  const { native } = setup()
  native.keychain.set('App/a', 'value-a')
  native.keychain.set('App/b', 'value-b')
  native.keychainControl.needsPrompt.add('App/b')
  assert.deepEqual(await desktop.readKeychainWithoutPrompt('App', 'a'), { state: 'found', value: 'value-a' })
  assert.deepEqual(await desktop.readKeychainWithoutPrompt('App', 'missing'), { state: 'not-found' })
  assert.deepEqual(await desktop.readKeychainWithoutPrompt('App', 'b'), { state: 'interaction-required' })
  native.keychainControl.respond = () => ({ ok: false, error: 'denied', code: -25293 })
  await assert.rejects(desktop.readKeychainWithoutPrompt('App', 'a'), (error) => error.reason === 'denied')
})

test('an add-on without keychain-interaction-control refuses a no-prompt request instead of prompting', async () => {
  resetAll()
  installManualScheduler()
  const native = installNative({}, ['secure-storage'])
  await assert.rejects(desktop.readKeychainWithoutPrompt('App', 'a'), (error) => device.isDeviceCapabilityError(error))
  await assert.rejects(desktop.createKeychainSecureStorageAdapter('App', { allowPrompt: false }).getItem('a'), (error) => device.isDeviceCapabilityError(error))
  assert.equal(native.called('keychain_get_async').length, 0, 'no request was started')
})

test('installDesktop passes secureStorageAllowPrompt to the adapter', async () => {
  const { native } = setup()
  native.keychainControl.needsPrompt.add('App/token')
  const installation = desktop.installDesktop({ secureStorageService: 'App', secureStorageAllowPrompt: false })
  try {
    await assert.rejects(device.getSecureItem('token'), (error) => error.reason === 'interaction-required')
  } finally {
    installation.uninstall()
  }
})
