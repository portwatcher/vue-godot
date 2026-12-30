import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, engine, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

test('permissions: one question at a time, with the new state as the answer', async () => {
  const native = installNative()
  native.permissions.microphone = 'prompt'
  install()
  assert.equal(await device.queryDevicePermission('microphone'), 'prompt')
  const answers = [device.requestDevicePermission('microphone'), device.requestDevicePermission('notifications')]
  await settle()
  assert.equal(native.named('requestPermission').length, 1)
  native.push({ type: 'permission', id: native.named('requestPermission')[0][0], state: 'denied' })
  await settle()
  native.push({ type: 'permission', id: native.named('requestPermission')[1][0], state: 'granted' })
  assert.deepEqual(await Promise.all(answers), ['denied', 'granted'])
  assert.equal(device.openAppSettings(), true)
  assert.equal(native.named('openAppSettings').length, 1)
  assert.equal(await device.requestDevicePermission('calendar'), 'unknown')
})

test('permissions: a service that is off says which setting to change', async () => {
  installNative()
  install()
  engine().settings['vue_godot_android/services/notifications'] = false
  await assert.rejects(device.requestDevicePermission('notifications'), /services\/notifications=true/)
})

test('network: state and changes; off without its setting', () => {
  const native = installNative({
    readNetwork: () => dictionary({ online: true, validated: false, network: 'wifi', metered: false }),
  })
  install()
  assert.deepEqual(device.getNetworkState(), { online: true, validated: false, type: 'wifi', metered: false })
  const states = []
  const subscription = device.onNetworkChange((state) => states.push(state))
  native.push({ type: 'network', online: false, validated: false, network: 'none', metered: false })
  subscription.disconnect()
  assert.deepEqual(states, [{ online: false, validated: false, type: 'none', metered: false }])
  assert.deepEqual(native.named('watchNetwork'), [[true], [false]])
  engine().settings['vue_godot_android/services/network_state'] = false
  assert.throws(() => device.getNetworkState(), { code: 'export-misconfiguration' })
})

test('system: languages, app state, haptics', () => {
  const native = installNative({ readLocales: () => 'zh-Hans-CN,en-US', hapticFeedback: () => true })
  install()
  assert.deepEqual(device.getPreferredLocales(), ['zh-Hans-CN', 'en-US'])
  const states = []
  device.onAppStateChange((event) => states.push(event))
  native.push({ type: 'app-state', state: 'background', at: 5 }, { type: 'app-state', state: 'active', at: 9 })
  assert.deepEqual(states, [{ state: 'background', at: 5 }, { state: 'active', at: 9 }])
  assert.equal(device.hapticFeedback('confirm'), true)
  assert.deepEqual(native.named('hapticFeedback'), [['confirm']])
})

test('sensors: the newest value, and the web orientation comes from it', async () => {
  let known = true
  const native = installNative({
    startSensor: () => known,
    readSensor: () => dictionary({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2, timestamp: 12 }),
  })
  install()
  const sensor = await device.startSensor('rotation-vector', { hz: 1000 })
  assert.deepEqual(native.named('startSensor'), [['rotation-vector', 200]])
  assert.equal(sensor.read().timestamp, 12)
  assert.equal(Math.round(device.readDeviceOrientation().alpha), 90)
  sensor.stop()
  sensor.stop()
  assert.equal(native.named('stopSensor').length, 1)
  known = false
  assert.equal(await device.startSensor('gyroscope'), null)
})

test('notifications: default channel once, replace, cancel and refusal', async () => {
  let allowed = true
  const native = installNative({ showNotification: () => allowed })
  install()
  await device.showNativeNotification('Hello', { id: 'a', body: 'B', openUrl: 'myapp://chat/1' })
  await device.showNativeNotification('Again')
  assert.equal(native.named('setNotificationChannel').length, 1)
  assert.deepEqual(JSON.parse(native.named('showNotification')[0][0]), {
    id: 'a', channel: 'default', title: 'Hello', body: 'B', openUrl: 'myapp://chat/1',
  })
  assert.notEqual(JSON.parse(native.named('showNotification')[1][0]).id, '')
  await device.cancelNativeNotification('a')
  assert.deepEqual(native.named('cancelNotification'), [['a']])
  allowed = false
  await assert.rejects(device.showNativeNotification('No'), { code: 'permission-denied' })
  native.permissions.notifications = 'prompt'
  await device.setNotificationChannel({ id: 'chat', name: 'Chat', importance: 'high' })
  assert.equal(native.named('setNotificationChannel').length, 2)
})

test('a tapped notification opens its link', () => {
  const native = installNative()
  install()
  const links = []
  device.onOpenUrl((event) => links.push(event))
  native.push({ type: 'link', url: 'myapp://chat/1#part', source: 'notification' })
  assert.deepEqual(links, [{ url: 'myapp://chat/1#part', source: 'notification' }])
})
