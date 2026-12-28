import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, install, installNative, isDeepLinkConfigured, reset, settle } from './helpers.mjs'

const LOGIN = 'https://example.com/login'
const PREFIXES = ['https://example.com/auth/done', 'myapp://auth']

beforeEach(reset)

async function openPage(options = {}) {
  const native = installNative()
  install()
  const result = device.openBrowserSession({ url: LOGIN, redirectPrefix: PREFIXES, ...options })
  result.catch(() => {})
  await settle()
  return { native, result, id: native.named('openPage')[0]?.[0] }
}

for (const url of ['https://example.com/auth/done?code=1', 'myapp://auth?code=1']) {
  test(`a page ends with ${url}`, async () => {
    const links = []
    const { native, result, id } = await openPage({ toolbarColor: '#112233' })
    device.onOpenUrl((event) => links.push(event.url))
    assert.deepEqual(native.named('openPage'), [[id, LOGIN, '#112233']])
    // Android reports the link first and the return to the app second.
    native.push({ type: 'link', url }, { type: 'browser', id, state: 'returned' })
    assert.deepEqual(await result, { type: 'redirect', url })
    assert.deepEqual(links, [])
  })
}

test('one prefix can be a string', async () => {
  const { native, result } = await openPage({ redirectPrefix: 'myapp://auth' })
  native.push({ type: 'link', url: 'myapp://auth/x' })
  assert.deepEqual(await result, { type: 'redirect', url: 'myapp://auth/x' })
})

test('coming back without a link is a dismissal; another link goes to the app', async () => {
  const links = []
  const { native, result, id } = await openPage()
  device.onOpenUrl((event) => links.push(event))
  native.push({ type: 'link', url: 'myapp://elsewhere' }, { type: 'browser', id, state: 'returned' })
  assert.deepEqual(await result, { type: 'dismissed' })
  assert.deepEqual(links, [{ url: 'myapp://elsewhere', source: 'link' }])
  // A late return link is an ordinary link.
  native.push({ type: 'link', url: 'myapp://auth?code=2' })
  assert.equal(links[1].url, 'myapp://auth?code=2')
})

test('a page that cannot open, a second page and an abort reject', async () => {
  const { native, result, id } = await openPage()
  await assert.rejects(device.openInAppBrowser('https://example.com/help'), /already open/)
  native.push({ type: 'browser', id, state: 'failed', error: 'No app can open web pages.' })
  await assert.rejects(result, /No app can open web pages/)

  const controller = new AbortController()
  const aborted = device.openBrowserSession({ url: LOGIN, redirectPrefix: PREFIXES, signal: controller.signal })
  await settle()
  controller.abort()
  await assert.rejects(aborted, { name: 'AbortError' })

  const help = device.openInAppBrowser('https://example.com/help')
  await settle()
  const [helpId] = native.named('openPage').at(-1)
  native.push({ type: 'browser', id: helpId, state: 'returned' })
  await help
})

test('refuses addresses that cannot work', async () => {
  installNative()
  install()
  const open = (options) => device.openBrowserSession({ url: LOGIN, redirectPrefix: PREFIXES, ...options })
  await assert.rejects(open({ url: 'javascript:alert(1)' }), TypeError)
  await assert.rejects(open({ redirectPrefix: [] }), TypeError)
  await assert.rejects(open({ redirectPrefix: 'auth' }), TypeError)
  await assert.rejects(open({ redirectPrefix: ['myapp://auth', 'other://auth'] }), {
    code: 'export-misconfiguration',
    message: /other:\/\/auth/,
  })
  // Android has a setting for https links, so one that is not set is a mistake.
  await assert.rejects(open({ redirectPrefix: ['myapp://auth', 'https://other.test/auth'] }), {
    code: 'export-misconfiguration',
    message: /with https:\/\/other\.test\/auth: /,
  })
})

test('the first link and later links reach the app once, also before it listens', async () => {
  const native = installNative()
  native.initialUrl = 'myapp://start'
  // Queued by the add-on before JavaScript ran.
  native.push({ type: 'link', url: 'myapp://early' })
  install()
  assert.equal(await device.readInitialOpenUrl(), 'myapp://start')
  assert.equal(await device.readInitialOpenUrl(), 'myapp://start')
  assert.equal(native.named('takeInitialUrl').length, 1)
  const first = []
  const second = []
  const subscription = device.onOpenUrl(({ url }) => first.push(url))
  device.onOpenUrl(({ url }) => second.push(url))
  native.push({ type: 'link', url: 'myapp://later' })
  subscription.disconnect()
  native.push({ type: 'link', url: 'myapp://last' })
  assert.deepEqual(first, ['myapp://early', 'myapp://later'])
  assert.deepEqual(second, ['myapp://later', 'myapp://last'])
})

test('links nobody listens to are bounded', () => {
  const native = installNative()
  install()
  for (let index = 0; index < 40; index++) native.push({ type: 'link', url: `myapp://${index}` })
  const urls = []
  device.onOpenUrl(({ url }) => urls.push(url))
  assert.equal(urls.length, 16)
  assert.equal(urls.at(-1), 'myapp://39')
})

test('a redirect prefix ends at a boundary', () => {
  const matches = device.matchesRedirectPrefix
  for (const [url, prefix] of [
    ['https://example.com/auth', 'https://example.com/auth'],
    ['HTTPS://Example.com/auth?code=1', 'https://example.com/auth'],
    ['https://example.com/auth/done', 'https://example.com/auth'],
    ['myapp://auth#x', 'myapp://auth'],
    ['myapp://anything', 'myapp://'],
  ]) {
    assert.equal(matches(url, prefix), true, `${url} | ${prefix}`)
  }
  for (const [url, prefix] of [
    ['https://example.com.evil.test/auth', 'https://example.com'],
    ['https://example.com@evil.test/', 'https://example.com'],
    ['https://example.com/authority', 'https://example.com/auth'],
    ['https://example.com/AUTH', 'https://example.com/auth'],
    ['otherapp://auth', 'myapp://auth'],
    ['anything', ''],
  ]) {
    assert.equal(matches(url, prefix), false, `${url} | ${prefix}`)
  }
})

test('compares a prefix with the link settings', () => {
  const settings = { schemes: ['myapp'], hosts: ['example.com/auth', 'www.example.com'] }
  for (const prefix of ['myapp://x', 'https://example.com/auth/x', 'https://www.example.com/any', 'MYAPP:/x']) {
    assert.equal(isDeepLinkConfigured(prefix, settings), true, prefix)
  }
  for (const prefix of ['http://example.com/auth', 'https://example.com/', 'https://a.example.com/auth', 'my://x', 'x']) {
    assert.equal(isDeepLinkConfigured(prefix, settings), false, prefix)
  }
})
