import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { document, host, inStep, task } from './setup.mjs'

const { body } = document
const TYPES = 'loadstart durationchange resize loadedmetadata loadeddata canplay canplaythrough play playing waiting pause ended seeking seeked error emptied'
let players = []
let covers = []

/** Stands in for the player of a phone. A test decides when something comes. */
function loadVideo(request) {
  let begin
  let refuse
  const log = []
  const player = {
    request, log, duration: NaN, position: 0, texture: null, width: 0, height: 0, frames: 0, dropped: 0, readyState: 1, buffered: [],
    ready: new Promise((resolve, reject) => ([begin, refuse] = [resolve, reject])),
    play: (from) => log.push(`play ${(player.position = from)}`),
    stop: () => log.push('stop'),
    set: (volume, rate) => log.push(`set ${volume} ${rate}`),
    seek: (to) => log.push(`seek ${(player.position = to)}`),
    release: () => log.push('release'),
    know(width, height, duration) {
      Object.assign(player, { width, height, duration })
      begin()
    },
    refuse: (message) => refuse(new Error(message)),
    level(readyState, buffered = player.buffered) {
      Object.assign(player, { readyState, buffered })
      request.onChange()
    },
    show() {
      player.texture ??= { of: request.url }
      player.frames++
      request.onFrame()
    },
  }
  players.push(player)
  return player
}
const listen = (element) => {
  const log = []
  for (const type of TYPES.split(' ')) element.addEventListener(type, () => log.push(type))
  return log
}
async function settled() {
  for (let count = 0; count < 3; count++) await task(0)
}
const make = (attributes = {}) => {
  const video = document.createElement('video')
  for (const [name, value] of Object.entries(attributes)) video.setAttribute(name, value)
  body.append(video)
  return video
}
async function open(attributes) {
  const video = make({ src: 'https://a.test/v.m3u8', ...attributes })
  const log = listen(video)
  await settled()
  const player = players.at(-1)
  player.know(640, 360, 20)
  await settled()
  return { video, player, log }
}
const shown = (video) => (host.flush(), host.textures.get(video._id))
const natural = (video) => (host.flush(), host.batch.nodes.get(video._id).natural)

beforeEach(() => {
  players = []
  covers = []
  body.replaceChildren()
  document.platform = {
    loadVideo,
    canPlayVideo: (type) => (type === 'application/x-mpegURL' ? 'maybe' : ''),
    loadImage: async (url) => {
      const cover = { texture: { cover: url }, width: 100, height: 200, released: false, release: () => (cover.released = true) }
      covers.push(cover)
      return cover
    },
  }
})
afterEach(() => {
  for (const element of [...body.children]) element.pause?.()
})

test('<video src>: loads step by step, plays, waits and ends', async () => {
  const { video, player, log } = await open()
  assert.equal(log.splice(0).join(' '), 'loadstart durationchange resize loadedmetadata')
  assert.deepEqual([video.readyState, video.networkState, video.duration, video.videoWidth, natural(video)], [1, 2, 20, 640, [640, 360]])
  assert.equal(player.request.preload, 'auto')
  const playing = video.play()
  await settled()
  assert.deepEqual(log.splice(0), ['play', 'waiting'])
  assert.equal(await Promise.race([playing.then(() => 'plays'), settled()]), undefined)
  player.show()
  player.level(4, [[0, 8]])
  await playing
  await settled()
  assert.deepEqual(log.splice(0), ['loadeddata', 'canplay', 'canplaythrough', 'playing'])
  assert.deepEqual([video.buffered.length, video.buffered.start(0), video.buffered.end(0), video.seekable.end(0), video.networkState], [1, 0, 8, 20, 1])
  assert.throws(() => video.buffered.end(1), { name: 'IndexSizeError' })
  assert.equal(shown(video), player.texture)
  player.position = 7
  player.level(2)
  player.level(4)
  await settled()
  assert.deepEqual(log.splice(0), ['waiting', 'canplay', 'canplaythrough', 'playing'])
  assert.equal(video.currentTime, 7)
  player.position = 20
  player.request.onEnd()
  await settled()
  assert.deepEqual([log.splice(0), video.ended, video.paused, video.currentTime], [['pause', 'ended'], true, true, 20])
  await video.play()
  assert.equal(player.log.at(-1), 'play 0')
  await inStep(assert)
})

test('<video src>: a seek ends when the picture is there', async () => {
  const { video, player, log } = await open()
  player.level(4)
  await settled()
  log.length = 0
  video.currentTime = 12
  player.position = 3
  assert.deepEqual([video.seeking, video.currentTime, player.log.at(-1)], [true, 12, 'seek 12'])
  await video.play()
  player.request.onSeeked()
  await settled()
  assert.deepEqual([video.seeking, log], [false, ['seeking', 'play', 'playing', 'seeked']])
  assert.equal(player.log.at(-1), 'play 12')
  video.playbackRate = 1.5
  video.muted = true
  assert.equal(player.log.at(-1), 'set 0 1.5')
})

test('<video src>: a loop goes on without `ended`', async () => {
  const { video, player, log } = await open({ loop: '', autoplay: '' })
  player.level(4)
  await settled()
  assert.equal(video.paused, false)
  log.length = 0
  player.position = 20
  player.request.onEnd()
  await settled()
  assert.deepEqual([log, player.log.at(-1), video.paused], [['seeking', 'seeked'], 'play 0', false])
})

test('<video src>: the cover goes with the first picture that plays', async () => {
  const { video, player } = await open({ poster: 'https://a.test/p.jpg' })
  player.show()
  player.level(4)
  await settled()
  assert.deepEqual([shown(video), natural(video), video.videoWidth], [covers[0].texture, [100, 200], 640])
  await video.play()
  player.show()
  await settled()
  assert.deepEqual([shown(video), natural(video), covers[0].released], [player.texture, [640, 360], true])
  // The next source starts with it again.
  video.src = 'https://a.test/w.m3u8'
  await settled()
  assert.equal(shown(video), covers[1].texture)
  assert.equal(player.log.at(-1), 'release')
})

test('<video src>: outside of the page it holds no player, and comes back to its place', async () => {
  const { video, player, log } = await open()
  player.level(4)
  await video.play()
  player.position = 5
  await settled()
  log.length = 0
  video.remove()
  await settled()
  assert.deepEqual([video.paused, video.duration, player.log.slice(-2)], [true, 20, ['stop', 'release']])
  body.append(video)
  await settled()
  assert.equal(players.length, 2)
  players[1].know(640, 360, 20)
  await settled()
  assert.deepEqual([players[1].log.at(-1), log], ['seek 5', ['pause']])
  // What the old player says does not count any more.
  player.request.onError('network', 'late')
  player.request.onEnd()
  assert.deepEqual([video.error, video.ended], [null, false])

  const alone = document.createElement('video')
  alone.src = 'https://a.test/alone.mp4'
  await settled()
  players[2].know(320, 240, 3)
  await settled()
  assert.deepEqual([alone.duration, alone.videoWidth, players[2].log.at(-1)], [3, 320, 'release'])
})

test('<video src>: errors before and after the beginning', async () => {
  const video = make({ src: 'https://a.test/none.mp4' })
  const log = listen(video)
  const playing = video.play()
  playing.catch(() => {})
  await settled()
  players[0].refuse('HTTP 404')
  await assert.rejects(playing, { name: 'NotSupportedError' })
  assert.deepEqual([video.error.code, video.networkState, players[0].log.at(-1)], [4, 3, 'release'])
  await settled()
  assert.deepEqual(log, ['play', 'loadstart', 'error'])
  video.load()
  await settled()
  players[1].know(640, 360, 20)
  await settled()
  players[1].level(4)
  await video.play()
  players[1].request.onError('network', 'The connection is gone')
  assert.deepEqual([video.error, video.paused], [{ code: 2, message: 'The connection is gone' }, true])
})

test('<video src>: the system stops it, `preload`, and no source', async () => {
  const { video, player, log } = await open({ preload: 'metadata' })
  assert.equal(player.request.preload, 'metadata')
  player.level(4)
  await video.play()
  player.request.onPause()
  await settled()
  assert.deepEqual([video.paused, log.at(-1)], [true, 'pause'])
  video.removeAttribute('src')
  video.load()
  await settled()
  assert.deepEqual([video.readyState, video.networkState, video.duration, player.log.at(-1), log.at(-1), players.length], [0, 0, NaN, 'release', 'emptied', 1])
  const quiet = make({ src: 'https://a.test/q.mp4', preload: 'none' })
  await settled()
  assert.equal(players.length, 1)
  void quiet.play().catch(() => {})
  assert.equal(players[1].request.preload, 'auto')
  assert.deepEqual([video.canPlayType('application/x-mpegURL'), video.canPlayType('video/x-flv')], ['maybe', ''])
  assert.deepEqual([HTMLMediaElement.HAVE_ENOUGH_DATA, video.HAVE_METADATA], [4, 1])
})
