import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const http = await import('../dist/loopback/http.js')
const { startLoopbackRedirectReceiver, LoopbackRedirectError } = await import('../dist/loopback/receiver.js')
const oauth = await import('../dist/loopback/oauth.js')

function request(target, { method = 'GET', host = '127.0.0.1:54321' } = {}) {
  const peer = new godot.StreamPeerTCP(`${method} ${target} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: test\r\n\r\n`)
  state().tcp.queue.push(peer)
  return peer
}

test('request heads parse; hosts must be the literal loopback address and port', () => {
  const head = http.parseRequestHead('GET /callback?code=a%20b&state=s HTTP/1.1\r\nHost: 127.0.0.1:5000\r\nX-A: 1\r\nx-a: 2')
  assert.equal(head.path, '/callback')
  assert.equal(head.query, 'code=a%20b&state=s')
  assert.equal(head.headers['x-a'], '1')
  assert.equal(http.parseRequestHead('GET callback HTTP/1.1'), null)
  assert.equal(http.parseRequestHead('GET / HTTP/2'), null)
  assert.ok(http.isAllowedHost('127.0.0.1:5000', '127.0.0.1', 5000))
  assert.ok(!http.isAllowedHost('localhost:5000', '127.0.0.1', 5000))
  assert.ok(!http.isAllowedHost('evil.example:5000', '127.0.0.1', 5000))
  assert.ok(http.isAllowedHost('[::1]:5000', '::1', 5000))
  assert.equal(http.escapeHtml(`<b a="x">'&`), '&#60;b a=&#34;x&#34;&#62;&#39;&#38;')
})

test('the receiver answers the first GET on its path and stops listening', async () => {
  resetAll()
  const clock = installManualScheduler()
  const receiver = await startLoopbackRedirectReceiver({ response: () => ({ title: 'Done <ok>', message: 'Back to the app' }) })
  assert.equal(receiver.redirectUri, 'http://127.0.0.1:54321/callback')
  assert.deepEqual(state().tcp.listening, { port: 54321, host: '127.0.0.1' })
  const favicon = request('/favicon.ico')
  const post = request('/callback?code=x', { method: 'POST' })
  const wrongHost = request('/callback?code=x', { host: 'attacker.example:54321' })
  const good = request('/callback?code=abc&state=xyz&code=second')
  clock.tick(50)
  const result = await receiver.wait()
  assert.equal(result.params.code, 'abc')
  assert.equal(result.params.state, 'xyz')
  assert.deepEqual(result.query.getAll('code'), ['abc', 'second'])
  assert.match(favicon.response, /^HTTP\/1\.1 404/)
  assert.match(post.response, /^HTTP\/1\.1 405/)
  assert.match(post.response, /Allow: GET/)
  assert.match(wrongHost.response, /^HTTP\/1\.1 400/)
  assert.match(good.response, /^HTTP\/1\.1 200/)
  assert.match(good.response, /Cache-Control: no-store/)
  assert.match(good.response, /Done &#60;ok&#62;/)
  assert.equal(state().tcp.stopped, true)
  assert.equal(clock.timerCount(), 0)
})

test('the receiver can redirect the browser, and rejects on timeout, abort and close', async () => {
  resetAll()
  let clock = installManualScheduler()
  const redirecting = await startLoopbackRedirectReceiver({ response: () => ({ redirect: 'https://example.com/done' }) })
  const peer = request('/callback?state=1')
  clock.tick(50)
  await redirecting.wait()
  assert.match(peer.response, /^HTTP\/1\.1 302/)
  assert.match(peer.response, /Location: https:\/\/example\.com\/done/)

  resetAll()
  clock = installManualScheduler()
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => fakeNow
  try {
    const slow = await startLoopbackRedirectReceiver({ timeoutMs: 1000 })
    fakeNow += 2000
    clock.tick(50)
    await assert.rejects(slow.wait(), (error) => error instanceof LoopbackRedirectError && error.code === 'timeout')
  } finally {
    Date.now = realNow
  }

  const listeners = []
  const signal = { aborted: false, addEventListener: (_type, listener) => listeners.push(listener) }
  const aborted = await startLoopbackRedirectReceiver({ signal })
  listeners[0]()
  await assert.rejects(aborted.wait(), (error) => error.code === 'aborted')

  const closed = await startLoopbackRedirectReceiver()
  closed.close()
  await assert.rejects(closed.wait(), (error) => error.code === 'closed')

  state().tcp.failListen = true
  await assert.rejects(startLoopbackRedirectReceiver(), (error) => error.code === 'listen-failed')
})

test('PKCE and state follow RFC 7636 and the sign-in contract', () => {
  assert.equal(oauth.createPkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  const pair = oauth.createPkcePair()
  assert.match(pair.verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.match(pair.challenge, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(pair.method, 'S256')
  assert.equal(oauth.createPkcePair({ verifierBytes: 96 }).verifier.length, 128)
  assert.throws(() => oauth.createPkcePair({ verifierBytes: 31 }), RangeError)
  assert.throws(() => oauth.createPkceChallenge('short'), TypeError)
  const state1 = oauth.createOAuthState()
  assert.match(state1, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(state1, oauth.createOAuthState())
})

async function authorize(respond, options = {}) {
  resetAll()
  const clock = installManualScheduler()
  const native = installNative()
  let opened = ''
  const pending = oauth.runLoopbackAuthorization({
    buildAuthorizeUrl: ({ port, state: s, codeChallenge, codeChallengeMethod }) =>
      `https://login.example/native?port=${port}&state=${s}&code_challenge=${codeChallenge}&code_challenge_method=${codeChallengeMethod}`,
    open: (url) => {
      opened = url
    },
    ...options,
  })
  await new Promise((resolve) => setImmediate(resolve))
  const url = new URL(opened)
  request(`/callback?${respond(url.searchParams.get('state'))}`)
  clock.tick(50)
  return { pending, url, native }
}

test('runLoopbackAuthorization returns code and verifier, brings the app forward', async () => {
  const { pending, url, native } = await authorize((s) => `code=the-code&state=${s}`)
  const result = await pending
  assert.equal(result.code, 'the-code')
  assert.equal(result.port, 54321)
  assert.equal(url.searchParams.get('code_challenge'), oauth.createPkceChallenge(result.codeVerifier))
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(native.called('activate_app').length, 1)
})

test('runLoopbackAuthorization rejects a foreign state and reports an error redirect', async () => {
  const mismatch = await authorize(() => 'code=x&state=forged')
  await assert.rejects(mismatch.pending, (error) => error instanceof oauth.OAuthRedirectError && error.error === 'state_mismatch')
  const denied = await authorize((s) => `error=access_denied&error_description=No%20thanks&state=${s}`)
  await assert.rejects(denied.pending, (error) => error.error === 'access_denied' && error.description === 'No thanks')
  const empty = await authorize((s) => `state=${s}`, { activateOnRedirect: false })
  await assert.rejects(empty.pending, (error) => error.error === 'invalid_response')
  assert.equal(empty.native.called('activate_app').length, 0)
})
