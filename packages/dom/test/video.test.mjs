import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, test } from 'node:test'
import { Document } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'

const { body } = document
const TYPES = 'loadstart durationchange resize loadedmetadata loadeddata canplay canplaythrough play playing pause ended seeking ratechange volumechange error emptied'
const LOADED = 'loadstart durationchange resize loadedmetadata loadeddata canplay canplaythrough'
let players = []
const { warn } = console
let warnings = []

/** Stands in for `createStreamPlayer()`. A test decides when a picture comes. */
function playStream(stream, end, frame) {
  let begin
  const player = { stream, end, wantsPictures: Boolean(frame), log: [], duration: Infinity, position: 0, texture: null, width: 0, height: 0, frames: 0 }
  player.ready = new Promise((resolve) => (begin = resolve))
  player.show = (width, height) => {
    player.texture ??= { of: stream }
    Object.assign(player, { width, height, frames: player.frames + 1 })
    begin()
    frame?.()
  }
  player.hear = begin
  player.enable = (texture) => {
    player.texture = texture
    frame()
  }
  player.play = (from) => player.log.push(`play ${(player.position = from)}`)
  player.stop = () => player.log.push('stop')
  player.set = (volume) => player.log.push(`set ${volume}`)
  player.release = () => player.log.push('release')
  players.push(player)
  return player
}
const stream = (name = 'a') => ({ name, getTracks: () => [] })
/** As the real class. By this name Vue knows that it must not wrap the object. */
const markStream = (name) => ({ ...stream(name), [Symbol.toStringTag]: 'MediaStream' })
const listen = (element) => {
  const log = []
  for (const type of TYPES.split(' ')) element.addEventListener(type, () => log.push(type))
  return log
}
/** Lets the events come that are on their way. Timers of the same length run in order, also on a busy computer. */
async function settled() {
  for (let count = 0; count < 3; count++) await task(0)
}
/** The size that the engine has for a node. */
const natural = (element, engine = host) => (engine.flush(), engine.batch.nodes.get(element._id).natural)
const state = ({ paused, ended, readyState, duration, videoWidth, videoHeight }) => [paused, ended, readyState, duration, videoWidth, videoHeight]
const make = (tag = 'video') => {
  const element = document.createElement(tag)
  body.append(element)
  return element
}
async function start(element) {
  const playing = element.play()
  await settled()
  players.findLast((player) => player.wantsPictures).show(640, 360)
  await playing
  await settled()
}

beforeEach(() => {
  players = []
  warnings = []
  console.warn = (text) => warnings.push(text)
  body.replaceChildren()
  document.platform = { playStream }
})
afterEach(() => {
  console.warn = warn
  for (const element of [...body.children]) element.pause?.()
})

test('<video>: a stream, its events, its size and its picture', async () => {
  const video = make()
  const log = listen(video)
  assert.ok(video instanceof HTMLVideoElement && video instanceof HTMLMediaElement)
  assert.deepEqual([video.srcObject, ...state(video)], [null, true, false, 0, NaN, 0, 0])
  assert.deepEqual(natural(video), [300, 150])
  const source = stream()
  video.srcObject = source
  assert.equal(video.srcObject, source)
  await settled()
  assert.deepEqual(log, ['loadstart'])
  players[0].show(320, 240)
  await settled()
  assert.equal(log.join(' '), LOADED)
  assert.deepEqual([video.currentSrc, ...state(video)], ['', true, false, 4, Infinity, 320, 240])
  assert.deepEqual(natural(video), [320, 240])
  assert.equal(host.textures.get(video._id), players[0].texture)
  assert.equal(players[0].log.includes('play 0'), false)

  log.length = 0
  await video.play()
  await settled()
  assert.deepEqual([log, players[0].log], [['play', 'playing'], ['set 1', 'play 0']])
  players[0].position = 1.5
  assert.equal(video.currentTime, 1.5)
  // A live stream has only its present.
  video.currentTime = 0
  video.playbackRate = 2
  assert.deepEqual([video.currentTime, video.playbackRate], [1.5, 1])
  video.volume = 0.5
  video.muted = true
  assert.deepEqual(players[0].log.slice(2), ['set 0.5', 'set 0'])
  video.pause()
  assert.deepEqual([video.paused, video.currentTime, players[0].log.at(-1)], [true, 1.5, 'stop'])
  await video.play()
  assert.equal(players[0].log.at(-1), 'play 1.5')
  await settled()
  assert.deepEqual(log.slice(2), ['volumechange', 'volumechange', 'pause', 'play', 'playing'])
  await inStep(assert)
})

test('<video>: another size in the middle, and nothing for the engine when only the picture changes', async () => {
  const video = make()
  video.srcObject = stream()
  await start(video)
  const log = listen(video)
  const { setTexture } = host
  let calls = 0
  host.setTexture = (...values) => (calls++, setTexture.apply(host, values))
  let sizes = 0
  const { setNaturalSize } = host.batch
  host.batch.setNaturalSize = (...values) => (sizes++, setNaturalSize.apply(host.batch, values))
  try {
    for (let count = 0; count < 5; count++) {
      players[0].show(640, 360)
      await settled()
    }
    assert.deepEqual([calls, sizes, log], [0, 0, []])
    players[0].show(320, 240)
    await settled()
    assert.deepEqual([calls, sizes, log], [1, 1, ['resize']])
    assert.deepEqual([natural(video), video.videoWidth, video.videoHeight], [[320, 240], 320, 240])
  } finally {
    host.setTexture = setTexture
    host.batch.setNaturalSize = setNaturalSize
  }
  // The track is not enabled: no picture, and the box stays.
  const { texture } = players[0]
  players[0].enable(null)
  await settled()
  assert.deepEqual([host.textures.has(video._id), natural(video)], [false, [320, 240]])
  players[0].enable(texture)
  await settled()
  assert.equal(host.textures.get(video._id), texture)
})

test('<video>: autoplay, but not after pause()', async () => {
  body.innerHTML = '<video autoplay muted playsinline></video>'
  const video = body.firstElementChild
  assert.deepEqual([video.autoplay, video.muted, video.playsInline], [true, true, true])
  video.srcObject = stream()
  await settled()
  players[0].show(320, 240)
  await settled()
  assert.deepEqual([video.paused, players[0].log], [false, ['set 0', 'play 0']])
  const other = make()
  other.autoplay = true
  other.srcObject = stream()
  other.pause()
  await settled()
  players[1].show(320, 240)
  await settled()
  assert.equal(other.paused, true)
})

test('<video>: play() rejects after pause() and with another stream', async () => {
  const video = make()
  video.srcObject = stream('a')
  const first = video.play()
  video.pause()
  await assert.rejects(first, { name: 'AbortError' })
  const second = video.play()
  await settled()
  video.srcObject = stream('b')
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(players[0].log.at(-1), 'release')
  await start(video)
  assert.equal(host.textures.get(video._id).of.name, 'b')
  const log = listen(video)
  video.srcObject = null
  await settled()
  assert.deepEqual([log, video.paused, video.videoWidth, natural(video), host.textures.has(video._id)], [['emptied'], true, 0, [300, 150], false])
  assert.equal(players[1].log.at(-1), 'release')
  // The late answer of a stream that is not wanted any more.
  video.srcObject = stream('c')
  await settled()
  video.srcObject = null
  players[2].show(100, 100)
  await settled()
  assert.deepEqual([natural(video), video.readyState], [[300, 150], 0])
  for (const value of [5, 'x', {}]) assert.throws(() => (video.srcObject = value), TypeError)
  video.srcObject = undefined
  assert.equal(video.srcObject, null)
})

test('<video>: the end of the stream', async () => {
  const video = make()
  video.srcObject = stream()
  await start(video)
  const log = listen(video)
  players[0].position = 3
  players[0].end()
  await settled()
  assert.deepEqual([log, state(video), video.currentTime], [['pause', 'ended'], [true, true, 4, Infinity, 640, 360], 3])
  // The last picture stays.
  assert.equal(host.textures.get(video._id), players[0].texture)
  assert.equal(players[0].log.includes('release'), false)
  video.remove()
  await settled()
  assert.equal(players[0].log.at(-1), 'release')

  // Without a page nobody frees the element.
  const audio = document.createElement('audio')
  audio.srcObject = stream()
  await settled()
  players[1].hear()
  await settled()
  players[1].end()
  assert.deepEqual([audio.ended, players[1].log.at(-1)], [true, 'release'])
  // It ends before there was anything.
  const early = make()
  early.srcObject = stream()
  const playing = early.play()
  await settled()
  players[2].end()
  await assert.rejects(playing, { name: 'AbortError' })
  assert.deepEqual([early.ended, players[2].log.at(-1)], [true, 'release'])
})

test('<video>: out of the page it stops, and back in the page it shows the stream again', async () => {
  const video = make()
  video.autoplay = true
  video.srcObject = stream()
  await start(video)
  const log = listen(video)
  // Another place in the same turn.
  const box = document.createElement('div')
  body.append(box)
  video.remove()
  box.append(video)
  await settled()
  assert.deepEqual([players.length, video.paused, log], [1, false, []])
  assert.equal(host.textures.get(video._id), players[0].texture)
  assert.deepEqual(natural(video), [640, 360])
  await inStep(assert)

  video.remove()
  await settled()
  assert.deepEqual([video.paused, log.splice(0), players[0].log.slice(-2)], [true, ['pause'], ['stop', 'release']])
  host.flush()
  assert.deepEqual([host.textures.size, video.readyState], [0, 4])
  body.append(video)
  await settled()
  // The box does not jump while the stream opens again.
  assert.deepEqual([natural(video), video.videoWidth], [[640, 360], 640])
  players[1].show(640, 360)
  await settled()
  // As in browsers: no event, and it does not start alone.
  assert.deepEqual([log, video.paused], [[], true])
  assert.equal(host.textures.get(video._id), players[1].texture)
  await inStep(assert)
})

test('<video> and <audio> go on in another window', async () => {
  const second = new Document()
  const other = new FakeHost()
  second.attach(other, { ...ENVIRONMENT, width: 800 })
  second.platform = { playStream }
  const video = make()
  const audio = make('audio')
  video.srcObject = stream('call')
  audio.srcObject = stream('music')
  await start(video)
  const playing = audio.play()
  await settled()
  players[1].hear()
  await playing
  await settled()
  const logs = [listen(video), listen(audio)]

  second.body.append(video, audio)
  await settled()
  assert.deepEqual([video.ownerDocument === second, video.paused, audio.paused, logs, players.length], [true, false, false, [[], []], 2])
  host.flush()
  assert.deepEqual([host.textures.size, other.textures.get(video._id)], [0, players[0].texture])
  assert.deepEqual(natural(video, other), [640, 360])
  players[0].show(320, 240)
  await settled()
  assert.deepEqual(natural(video, other), [320, 240])
  await inStep(assert)
  await inStep(assert, second, other)

  // A new stream asks the platform of the window where the element is now.
  const asked = []
  second.platform = { playStream: (...values) => (asked.push(values[0].name), playStream(...values)) }
  video.srcObject = stream('next')
  await start(video)
  assert.deepEqual(asked, ['next'])

  // The window closes, and nobody stopped the sound.
  second.detach()
  await task(300)
  assert.deepEqual([video.paused, audio.paused], [true, true])
  assert.deepEqual([players[2].log.at(-1), players[1].log.at(-1)], ['release', 'release'])
})

test('<audio>: only the sound of a stream', async () => {
  const audio = new Audio()
  const log = listen(audio)
  audio.srcObject = stream()
  const playing = audio.play()
  await settled()
  assert.equal(players[0].wantsPictures, false)
  players[0].hear()
  await playing
  await settled()
  assert.equal(log.join(' '), 'play loadstart durationchange loadedmetadata loadeddata canplay canplaythrough playing')
  audio.pause()
  // The page can forget it now, and nobody would free the players.
  assert.equal(players[0].log.at(-1), 'release')
  log.length = 0
  const again = audio.play()
  await settled()
  players[1].hear()
  await again
  await settled()
  assert.deepEqual(log, ['pause', 'play', 'playing'])
  audio.srcObject = null
  assert.equal(players[1].log.at(-1), 'release')
})

test('without a way to play, there is a warning and an error', async () => {
  document.platform = {}
  const video = make()
  const log = listen(video)
  video.srcObject = stream()
  await settled()
  assert.match(warnings.join(), /playStream/)
  assert.deepEqual([log.at(-1), video.error.code], ['error', 4])
  await assert.rejects(video.play(), { name: 'NotSupportedError' })
  document.platform = { playStream: () => { throw new Error('no tree') } }
  const other = make('audio')
  other.srcObject = stream()
  await assert.rejects(other.play(), { name: 'NotSupportedError', message: /no tree/ })

  warnings = []
  const file = make()
  file.src = 'film.mp4'
  await assert.rejects(file.play(), { name: 'NotSupportedError' })
  assert.match(warnings.join(), /srcObject/)
  assert.equal(file.canPlayType('video/mp4'), '')
})

test('requestVideoFrameCallback() runs once for a new picture', async () => {
  const video = make()
  video.srcObject = stream()
  const seen = []
  video.requestVideoFrameCallback((now, { width, height, presentedFrames }) => seen.push([typeof now, width, height, presentedFrames]))
  video.cancelVideoFrameCallback(video.requestVideoFrameCallback(() => seen.push('cancelled')))
  await start(video)
  players[0].show(640, 360)
  assert.deepEqual(seen, [['number', 640, 360, 1]])
  // One that asks again gets the next picture.
  const ask = () => video.requestVideoFrameCallback((_now, { presentedFrames }) => (seen.push(presentedFrames), ask()))
  ask()
  players[0].show(640, 360)
  players[0].enable(null)
  players[0].show(320, 240)
  assert.deepEqual(seen.slice(1), [3, 4])
})

test('<video> in a Vue template', async () => {
  const { createApp, h, nextTick, ref } = createRequire(import.meta.url)('vue')
  const source = ref(null)
  const app = createApp(() => h('video', { autoplay: '', muted: '', srcObject: source.value }))
  app.mount(body)
  const video = body.firstElementChild
  source.value = markStream('call')
  await nextTick()
  await settled()
  assert.deepEqual([players.length, players[0].stream === video.srcObject, video.hasAttribute('srcobject'), video.muted], [1, true, false, true])
  players[0].show(320, 240)
  await settled()
  assert.equal(video.paused, false)
  app.unmount()
  await settled()
  assert.deepEqual([video.paused, players[0].log.at(-1)], [true, 'release'])
})

test('the children of <video> are for browsers without it', async () => {
  body.innerHTML = '<video><p>Your browser is old</p></video>'
  host.flush()
  assert.equal(body.textContent, 'Your browser is old')
  assert.equal(host.dump().includes('old'), false)
})
