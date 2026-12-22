import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

test('answers belong to their request, in any order', async () => {
  const native = installNative()
  install({ secureStorageName: 'account' })
  const write = device.setSecureItem('token', 'secret')
  const read = device.getSecureItem('token')
  const absent = device.getSecureItem('absent')
  const remove = device.removeSecureItem('token')
  await settle()
  assert.deepEqual(
    native.named('secureStorage').map(([, ...rest]) => rest),
    [
      ['write', 'account', 'token', 'secret'],
      ['read', 'account', 'token', ''],
      ['read', 'account', 'absent', ''],
      ['delete', 'account', 'token', ''],
    ],
  )
  const ids = native.named('secureStorage').map(([id]) => id)
  native.push(
    { type: 'secure-storage', id: ids[3], ok: true, found: false, value: '' },
    { type: 'secure-storage', id: ids[2], ok: true, found: false, value: '' },
    { type: 'secure-storage', id: ids[1], ok: true, found: true, value: 'secret' },
    { type: 'secure-storage', id: ids[0], ok: true, found: false, value: '' },
  )
  await Promise.all([write, remove])
  assert.equal(await read, 'secret')
  assert.equal(await absent, null)
})

for (const [native, reason] of [['key-lost', 'key-lost'], ['locked', 'locked'], ['failed', 'failed'], ['new-reason', 'failed']]) {
  test(`a failure with reason ${native} rejects with ${reason}`, async () => {
    const plugin = installNative()
    install()
    const read = device.getSecureItem('token')
    await settle()
    const [[id]] = plugin.named('secureStorage')
    plugin.push({ type: 'secure-storage', id, ok: false, reason: native, error: 'why' })
    await assert.rejects(read, (error) => {
      assert.equal(device.isSecureStorageError(error), true)
      assert.deepEqual([error.reason, error.operation], [reason, 'read'])
      assert.match(error.message, /why/)
      return true
    })
  })
}

test('an empty value is a value', async () => {
  const native = installNative()
  install()
  const read = device.getSecureItem('empty')
  await settle()
  const [[id]] = native.named('secureStorage')
  native.push({ type: 'secure-storage', id, ok: true, found: true, value: '' })
  assert.equal(await read, '')
})
