import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

test('registers nothing on Android', () => {
  globalThis.__godot.os = 'Android'
  installNative()
  assert.equal(install().statuses().back.state, 'unsupported-platform')
  assert.equal(device.deviceCapabilities.getAdapter('back'), null)
})

test('says what is missing when the add-on is not in the app', async () => {
  install()
  await assert.rejects(device.openBrowserSession({ url: 'https://a.test/', redirectPrefix: 'myapp://x' }), {
    code: 'missing-plugin',
    message: /addons\/vuegodot_ios/,
  })
})

test('takes the setup from the exported app', () => {
  installNative({ readExport: dictionary({ schemes: '', camera: false, microphone: false }) })
  const statuses = install().statuses()
  assert.equal(statuses['deep-links'].state, 'export-misconfiguration')
  assert.match(statuses.camera.message, /privacy\/camera_usage_description/)
  assert.match(statuses['microphone-capture'].message, /privacy\/microphone_usage_description/)
  assert.equal(statuses.network.state, 'supported')
  assert.equal(statuses.notifications.state, 'supported')
})

test('tells iOS the scheme that ends a page', async () => {
  const native = installNative()
  install()
  const signedIn = device.openBrowserSession({ url: 'https://a.test/login', redirectPrefix: 'MyApp://return' })
  await settle()
  assert.deepEqual(native.named('openPage'), [[1, 'https://a.test/login', '', 'myapp']])
  native.push({ type: 'link', url: 'myapp://return?code=1', source: 'browser' }, { type: 'browser', id: 1, state: 'returned' })
  assert.deepEqual(await signedIn, { type: 'redirect', url: 'myapp://return?code=1' })
})

test('opens a page with the list of both phones: iOS has no https links', async () => {
  const native = installNative()
  install()
  const signedIn = device.openBrowserSession({
    url: 'https://a.test/login',
    redirectPrefix: ['HTTPS://a.test/return', 'myapp://return'],
  })
  await settle()
  assert.deepEqual(native.named('openPage'), [[1, 'https://a.test/login', '', 'myapp']])
  native.push({ type: 'link', url: 'myapp://return?code=1', source: 'browser' })
  assert.deepEqual(await signedIn, { type: 'redirect', url: 'myapp://return?code=1' })
})

test('refuses a page whose link does not come back to this app', async () => {
  const native = installNative()
  install()
  for (const [redirectPrefix, named] of [
    ['https://a.test/return', 'https://a.test/return'],
    [['https://a.test/return', 'https://b.test/return'], 'https://a.test/return, https://b.test/return'],
    // A scheme that is not set is a mistake, also beside one that is.
    [['https://a.test/return', 'wrong://return'], 'wrong://return'],
    [['wrong://return', 'myapp://return'], 'wrong://return'],
    [['http://a.test/return', 'myapp://return'], 'http://a.test/return'],
  ]) {
    await assert.rejects(device.openBrowserSession({ url: 'https://a.test/', redirectPrefix }), {
      code: 'export-misconfiguration',
      message: new RegExp(`with ${named}: .*vue_godot_ios/deep_links/schemes`),
    })
  }
  assert.deepEqual(native.named('openPage'), [])
})

test('follows the keyboard by the height of iOS, not by the one of Godot', () => {
  const insets = { keyboard: 900, keyboardVisible: true, keyboardNow: 300 }
  installNative({ readInsets: dictionary(insets) })
  install()
  assert.deepEqual(device.readInsets().keyboard, { height: 300, visible: true, animating: true, targetHeight: 900 })
  insets.keyboardNow = 900
  assert.deepEqual(device.readInsets().keyboard, { height: 900, visible: true, animating: false, targetHeight: 900 })
})

test('reads the time zone of the phone', () => {
  installNative({ readTimeZone: 'Asia/Tokyo' })
  assert.equal(device.getSystemTimeZone(), null)
  install()
  assert.equal(device.getSystemTimeZone(), 'Asia/Tokyo')
})
