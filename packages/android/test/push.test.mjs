import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, engine, install, installNative, reset } from './helpers.mjs'

beforeEach(reset)

const token = (value, more) => ({ type: 'push-token', ok: true, service: 'fcm', token: value, ...more })
const message = (type, values) => ({ type, message: JSON.stringify(values) })
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('push: one request for all who ask, and later only a changed token', async () => {
  const native = installNative()
  install()
  const changes = []
  device.onPushTokenChange(({ value }) => changes.push(value))
  const answers = [device.getPushToken(), device.getPushToken()]
  await settle()
  assert.equal(native.named('requestPushToken').length, 1)
  native.push(token('a'))
  assert.deepEqual(await Promise.all(answers), Array(2).fill({ type: 'fcm', value: 'a', environment: 'production' }))
  assert.deepEqual(changes, [])
  native.push(token('b'))
  assert.deepEqual(changes, ['b'])
  const next = device.getPushToken()
  await settle()
  native.push(token('b', { service: 'apns', environment: 'development' }))
  assert.deepEqual(await next, { type: 'apns', value: 'b', environment: 'development' })
  assert.deepEqual(changes, ['b'])
})

test('push: the reason of the phone, and a new try after it', async () => {
  const native = installNative()
  install()
  const failed = device.getPushToken()
  await settle()
  native.push({ type: 'push-token', ok: false, error: 'no valid aps-environment' })
  await assert.rejects(failed, /aps-environment/)
  const answer = device.getPushToken()
  await settle()
  native.push(token('a'))
  assert.equal((await answer).value, 'a')
})

test('push: the message that started the app waits for the first handler', () => {
  const native = installNative()
  native.push(message('push-opened', { id: '1', title: 'T', body: 'B', data: { url: '/a' } }))
  install()
  const opened = []
  const subscription = device.onPushOpened((entry) => opened.push(entry))
  assert.deepEqual(opened, [{ id: '1', title: 'T', body: 'B', data: { url: '/a' } }])
  native.push(message('push-opened', { id: '2' }))
  subscription.disconnect()
  subscription.disconnect()
  native.push(message('push-opened', { id: '3' }))
  assert.equal(opened.length, 2)
  device.onPushOpened(({ id }) => opened.push(id))
  assert.deepEqual(opened.slice(1), [{ id: '2', title: '', body: '', data: {} }, '3'])
})

test('push: a message while the app runs', () => {
  const native = installNative()
  install()
  const messages = []
  device.onPushMessage(({ data }) => messages.push(data))
  native.push(message('push-message', { id: '1', data: { body: '{}' } }))
  assert.deepEqual(messages, [{ body: '{}' }])
})

test('push: off without its setting', async () => {
  installNative()
  install()
  engine().settings['vue_godot_android/services/push'] = false
  await assert.rejects(device.getPushToken(), /services\/push=true/)
})
