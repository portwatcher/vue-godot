import assert from 'node:assert/strict'
import { register } from 'node:module'
import { afterEach, test } from 'node:test'

register('./godot-loader.mjs', import.meta.url)
const { UpdateError, isUpdateError, updater } = await import('../dist/index.js')

const signed = { manifest: '{"format":1}', signature: 'c2ln' }

/** The add-on, with a download that the test ends. */
function install(more = {}) {
  const calls = []
  // As in godot-js-runtime: a GDScript object has no methods of its own in JavaScript.
  const addon = {
    calls,
    state: () => '{"nativeId":"aa","builtIn":{"version":1,"name":"a"},"running":{"version":2,"name":"b"},"failed":[3],"startMs":1.5}',
    accepts: (...args) => (calls.push(['accepts', ...args]), 'not-newer'),
    download(url, manifest, signature, progress, done) {
      calls.push(['download', url, manifest, signature])
      this.progress = progress
      this.done = done
    },
    cancel() {
      calls.push(['cancel'])
      this.done.call('cancelled')
    },
    confirm: () => calls.push(['confirm']),
    restart: () => calls.push(['restart']),
    ...more,
  }
  globalThis.__updater = { call: (method, ...args) => addon[method](...args) }
  return addon
}
afterEach(() => delete globalThis.__updater)

test('without the add-on nothing fits and nothing fails', async () => {
  const none = { version: 0, name: '' }
  assert.deepEqual(updater.state(), { nativeId: '', builtIn: none, running: none, failed: [], startMs: 0 })
  assert.equal(updater.accepts(signed), 'other-native')
  updater.confirm()
  updater.restart()
  await assert.rejects(updater.download('https://example.org/p', signed), { name: 'UpdateError', code: 'other-native' })
})

test('state, accepts, confirm and restart reach the add-on', () => {
  const { calls } = install()
  assert.deepEqual(updater.state().running, { version: 2, name: 'b' })
  assert.equal(updater.accepts(signed), 'not-newer')
  updater.confirm()
  updater.restart()
  assert.deepEqual(calls, [['accepts', signed.manifest, signed.signature], ['confirm'], ['restart']])
})

test('accepts() does not throw for a wrong answer of a server', () => {
  const { calls } = install()
  for (const wrong of [{}, { manifest: null, signature: 'x' }, { manifest: '{}', signature: 5 }]) {
    assert.equal(updater.accepts(wrong), 'bad-manifest')
  }
  assert.deepEqual(calls, [])
})

test('a download reports its progress and ends', async () => {
  const addon = install()
  const progress = []
  const download = updater.download('https://example.org/p', signed, { onProgress: (...args) => progress.push(args) })
  addon.progress.call(5, 10)
  addon.progress.call(10, 10)
  addon.done.call('')
  assert.equal(await download, undefined)
  assert.deepEqual(progress, [[5, 10], [10, 10]])
  assert.deepEqual(addon.calls, [['download', 'https://example.org/p', signed.manifest, signed.signature]])
})

test('a failure is an UpdateError with its code', async () => {
  const addon = install()
  const download = updater.download('https://example.org/p', signed)
  addon.done.call('storage')
  const error = await download.catch((reason) => reason)
  assert.ok(isUpdateError(error) && error instanceof UpdateError)
  assert.equal(error.code, 'storage')
})

test('abort cancels and rejects with the reason of the signal', async () => {
  const addon = install()
  const controller = new AbortController()
  const download = updater.download('https://example.org/p', signed, { signal: controller.signal })
  controller.abort()
  await assert.rejects(download, { name: 'AbortError' })
  assert.deepEqual(addon.calls.at(-1), ['cancel'])
})

test('an aborted signal starts nothing, and a finished download does not listen any more', async () => {
  const addon = install()
  const reason = new Error('no')
  await assert.rejects(updater.download('u', signed, { signal: AbortSignal.abort(reason) }), reason)
  assert.deepEqual(addon.calls, [])
  const controller = new AbortController()
  const download = updater.download('u', signed, { signal: controller.signal })
  addon.done.call('')
  await download
  controller.abort()
  assert.equal(addon.calls.length, 1)
})
