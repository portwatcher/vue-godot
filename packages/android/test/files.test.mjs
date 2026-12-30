import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, engine, godotArray, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

const last = (native, method) => {
  const [id, options] = native.named(method).at(-1)
  return { id, options: JSON.parse(options) }
}

test('picks files, and an empty list means closed', async () => {
  const native = installNative()
  install()
  const picked = device.pickFiles({ accept: 'image/*', multiple: true, maxBytes: 100 })
  await settle()
  const { id, options } = last(native, 'pickFiles')
  assert.deepEqual(options, { accept: 'image/*', multiple: true, maxBytes: 100, source: 'auto' })
  const file = { name: 'a.png', mime: 'image/png', size: 3, lastModified: 5, path: '/cache/a.png' }
  native.push({ type: 'files', id, ok: true, files: godotArray([dictionary(file)]) })
  assert.deepEqual(await picked, [{ name: 'a.png', type: 'image/png', size: 3, lastModified: 5, path: '/cache/a.png' }])

  const closed = device.pickFiles()
  await settle()
  native.push({ type: 'files', id: last(native, 'pickFiles').id, ok: true, files: godotArray([]) })
  assert.deepEqual(await closed, [])
})

test('a refused file rejects with its reason, and the next request runs', async () => {
  const native = installNative()
  install()
  const first = device.pickFiles()
  const second = device.pickFiles()
  await settle()
  assert.equal(native.named('pickFiles').length, 1)
  native.push({ type: 'files', id: last(native, 'pickFiles').id, ok: false, reason: 'too-large', error: 'big' })
  await assert.rejects(first, (error) => device.isFileExchangeError(error) && error.reason === 'too-large')
  await settle()
  native.push({ type: 'files', id: last(native, 'pickFiles').id, ok: true, files: godotArray([]) })
  assert.deepEqual(await second, [])
})

test('saves data through a temporary file that is removed', async () => {
  const native = installNative()
  install()
  const saved = device.saveFile({ name: 'a.txt', type: 'text/plain', data: new Uint8Array([1, 2]) })
  await settle()
  const { id, options } = last(native, 'saveFile')
  assert.match(options.path, /^\/cache\//)
  assert.deepEqual([...engine().files[options.path]], [1, 2])
  native.push({ type: 'files', id, ok: true, saved: true, location: 'Download/a.txt' })
  assert.deepEqual(await saved, { saved: true, location: 'Download/a.txt' })
  assert.deepEqual(engine().removed, [options.path])

  const closed = device.saveFile({ name: 'b.txt', path: 'user://b.txt', ask: true })
  await settle()
  assert.deepEqual(last(native, 'saveFile').options, { name: 'b.txt', type: '', ask: true, path: '/data/files/b.txt' })
  native.push({ type: 'files', id: last(native, 'saveFile').id, ok: true, saved: false })
  assert.deepEqual(await closed, { saved: false })
})

test('shares text, address and files', async () => {
  const native = installNative()
  install()
  const shared = device.share({ title: 'T', text: 'Look', url: 'https://example.com', files: ['user://card.png'] })
  await settle()
  const { id, options } = last(native, 'share')
  assert.deepEqual(options, { title: 'T', text: 'Look\nhttps://example.com', files: ['/data/files/card.png'] })
  native.push({ type: 'files', id, ok: true })
  await shared
  await assert.rejects(device.share({}), TypeError)
})

test('the system loads a file: progress, the end, a failure and a stop', async () => {
  const native = installNative()
  install()
  const seen = []
  const request = { url: 'https://example.com/one.mp4', path: 'user://films/one.mp4' }
  const loaded = device.downloadFile({ ...request, onProgress: (progress) => seen.push(progress) })
  const { id, options } = last(native, 'startDownload')
  assert.deepEqual(options, { url: request.url, key: request.path, path: '/data/files/films/one.mp4', title: 'one.mp4' })
  native.push({ type: 'download-progress', items: godotArray([dictionary({ id, received: 5, total: 10 }), dictionary({ id: 99, received: 1, total: 1 })]) })
  native.push({ type: 'download', id, ok: true })
  await loaded
  assert.deepEqual(seen, [{ received: 5, total: 10 }])

  const failed = device.downloadFile(request)
  native.push({ type: 'download', id: last(native, 'startDownload').id, ok: false, reason: 'http', error: 'The server answered 403.' })
  await assert.rejects(failed, { name: 'DownloadError', reason: 'http' })

  const stop = new AbortController()
  const stopped = device.downloadFile({ ...request, signal: stop.signal })
  stop.abort()
  await assert.rejects(stopped, { name: 'AbortError' })
  assert.deepEqual(native.named('cancelDownload'), [[last(native, 'startDownload').id]])
})
