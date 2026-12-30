import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, engine, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

function open(options = {}) {
  let frame = null
  const native = installNative({
    takeVideoFrame: () => {
      const taken = frame
      frame = null
      return dictionary(taken ?? {})
    },
    readVideoPosition: () => native.position ?? 0,
    readVideoBuffered: () => [0, 4500],
  })
  install()
  const events = []
  const note = (name) => (...values) => events.push([name, ...values].join(' '))
  const video = device.openVideo({
    url: 'https://a.test/v.m3u8', preload: 'auto', ...options,
    onEnd: note('end'), onFrame: note('frame'), onChange: note('change'), onSeeked: note('seeked'), onPause: note('pause'), onError: note('error'),
  })
  const [id, json] = native.named('openVideo')[0]
  const tell = (what, data = {}) => native.push({ type: 'video', id, what, ...data })
  const show = (width, height, more = {}) => {
    frame = { width, height, x: 0, y: 1, a: 1, b: 0, c: 0, d: -1, ...more }
    native.push({ type: 'video-frame' })
  }
  return { native, video, events, id, asked: JSON.parse(json), tell, show }
}

test('video: opens, tells its size, and draws each picture once', async () => {
  const { native, video, events, asked, id, tell, show } = open()
  assert.deepEqual(asked, { url: 'https://a.test/v.m3u8', preload: 'auto', target: 77 })
  assert.deepEqual([video.texture, video.readyState, video.duration], [null, 1, NaN])
  tell('state', { width: 640, height: 360, duration: 20500, readyState: 1, dropped: 0 })
  await video.ready
  assert.deepEqual([video.width, video.height, video.duration, events], [640, 360, 20.5, []])
  tell('state', { width: 640, height: 360, duration: -1, readyState: 4, dropped: 2 })
  assert.deepEqual([video.readyState, video.duration, video.dropped, video.buffered, events], [4, Infinity, 2, [[0, 4.5]], ['change']])
  show(640, 360)
  const { texture } = video
  const viewport = texture.of
  assert.deepEqual([viewport.size.x, viewport.size.y, viewport.render_target_update_mode, viewport.children[0].size.y], [640, 360, 1, 360])
  assert.deepEqual(viewport.children[0].material.values.turn.values, [1, 0, 0, -1])
  assert.equal(viewport.children[0].material.values.start.y, 1)
  // It was taken already.
  native.push({ type: 'video-frame' })
  show(1280, 720)
  assert.deepEqual([video.frames, video.texture === texture, video.width, viewport.size.x], [2, true, 1280, 1280])
  video.release()
  video.release()
  assert.deepEqual([native.named('closeVideo'), viewport.freed], [[[id]], true])
  show(1, 1)
  tell('ended')
  assert.deepEqual(events, ['change', 'frame', 'frame'])
})

test('video: play, seek and what the system says', () => {
  const { native, video, events, id, tell } = open()
  native.position = 3000
  // Almost the same place is no seek.
  video.play(3.04)
  assert.deepEqual([native.named('seekVideo'), native.named('playVideo')], [[], [[id]]])
  video.seek(9.5)
  video.seek(12)
  assert.equal(video.position, 12)
  tell('seeked', { to: 9500 })
  assert.deepEqual([video.position, events], [12, []])
  tell('seeked', { to: 12000 })
  native.position = 12100
  assert.deepEqual([video.position, events], [12.1, ['seeked']])
  video.play(0)
  assert.deepEqual(native.named('seekVideo'), [[id, 9500], [id, 12000], [id, 0]])
  video.set(1, 1)
  video.set(0, 1.5)
  assert.deepEqual(native.named('setVideo'), [[id, 0, 1500]])
  video.stop()
  assert.deepEqual(native.named('pauseVideo'), [[id]])
  tell('paused')
  tell('ended')
  assert.deepEqual(events.slice(1), ['pause', 'end'])
})

test('video: errors before and after it is ready', async () => {
  const first = open()
  first.tell('failed', { reason: 'network', error: 'HTTP 404' })
  await assert.rejects(first.video.ready, { name: 'VideoError', reason: 'network', message: 'HTTP 404' })
  reset()
  const second = open()
  second.tell('state', { width: 4, height: 4, duration: 1000, readyState: 4 })
  second.tell('failed', { reason: 'what', error: 'broken' })
  await settle()
  assert.deepEqual(second.events, ['error unsupported broken'])
})

test('video: says what is missing', () => {
  const request = { url: 'a', preload: 'auto' }
  assert.throws(() => device.openVideo(request), /no "video" adapter/)
  assert.equal(device.canPlayVideo('video/mp4'), '')
  installNative()
  install()
  assert.deepEqual(['video/mp4; codecs="avc1.42E01E"', 'application/x-mpegURL', 'video/webm', 'text/html'].map(device.canPlayVideo), ['maybe', 'maybe', 'maybe', ''])
  engine().driver = 'vulkan'
  assert.throws(() => device.openVideo(request), /Compatibility renderer/)
  engine().driver = 'opengl3'
  engine().settings['vue_godot_android/services/video'] = false
  assert.throws(() => device.openVideo(request), /set vue_godot_android\/services\/video=true/)
})
