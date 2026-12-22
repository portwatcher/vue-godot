import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { document, inStep } from './setup.mjs'

const { body } = document
const wait = (time = 15) => new Promise((done) => setTimeout(done, time))
const TYPES = 'loadstart loadedmetadata canplaythrough play playing pause ended timeupdate seeked volumechange error emptied'
let sounds = []
beforeEach(() => {
  sounds = []
  body.replaceChildren()
  document.platform = {
    loadAudio: async (url, end) => {
      const sound = { url, end, log: [], duration: 2, position: 0 }
      sounds.push(sound)
      await Promise.resolve()
      if (url.includes('bad')) throw new Error('no sound')
      sound.play = (from) => sound.log.push(`play ${(sound.position = from)}`)
      sound.stop = () => sound.log.push('stop')
      sound.set = (volume, rate) => sound.log.push(`set ${volume} ${rate}`)
      sound.release = () => sound.log.push('release')
      return sound
    },
  }
})
const listen = (audio) => {
  const log = []
  for (const type of TYPES.split(' ')) audio.addEventListener(type, () => log.push(type))
  return log
}

test('new Audio(): play to the end, then again from the start', async () => {
  const audio = new Audio('a.mp3')
  const log = listen(audio)
  assert.ok(audio instanceof HTMLAudioElement)
  assert.equal(audio.paused, true)
  assert.ok(Number.isNaN(audio.duration))
  await audio.play()
  assert.equal(audio.paused, false)
  await wait()
  assert.deepEqual(log, ['play', 'loadstart', 'loadedmetadata', 'canplaythrough', 'playing'])
  assert.equal(sounds.length, 1)
  assert.deepEqual(sounds[0].log, ['set 1 1', 'play 0'])
  assert.equal(audio.duration, 2)
  sounds[0].position = 1.5
  assert.equal(audio.currentTime, 1.5)
  sounds[0].end()
  assert.deepEqual([audio.ended, audio.paused, audio.currentTime], [true, true, 2])
  await wait()
  assert.deepEqual(log.slice(5), ['timeupdate', 'pause', 'ended'])
  await audio.play()
  assert.equal(sounds[0].log.at(-1), 'play 0')
  audio.pause()
})

test('audio: pause keeps the place, currentTime moves it', async () => {
  const audio = new Audio('a.mp3')
  await audio.play()
  sounds[0].position = 0.75
  audio.pause()
  assert.deepEqual([audio.paused, audio.currentTime, sounds[0].log.at(-1)], [true, 0.75, 'stop'])
  audio.currentTime = 9
  assert.equal(audio.currentTime, 2)
  audio.currentTime = 0.5
  await audio.play()
  assert.equal(sounds[0].log.at(-1), 'play 0.5')
  audio.volume = 0.25
  audio.muted = true
  audio.playbackRate = 2
  assert.deepEqual(sounds[0].log.slice(-3), ['set 0.25 1', 'set 0 1', 'set 0 2'])
  assert.throws(() => (audio.volume = 2), { name: 'IndexSizeError' })
  audio.pause()
})

test('audio: play() rejects after pause(), a new source and an error', async () => {
  const audio = new Audio('a.mp3')
  const first = audio.play()
  audio.pause()
  await assert.rejects(first, { name: 'AbortError' })
  await wait()
  assert.equal(sounds[0].log.includes('play 0'), false)
  const second = audio.play()
  await second
  audio.src = 'b.mp3'
  assert.deepEqual(sounds[0].log.slice(-2), ['stop', 'release'])
  await wait()
  assert.equal(sounds[1].url.endsWith('b.mp3'), true)
  const bad = new Audio('bad.mp3')
  const log = listen(bad)
  await assert.rejects(bad.play(), { name: 'NotSupportedError' })
  await wait()
  assert.equal(log.at(-1), 'error')
  assert.equal(bad.error.code, 4)
  assert.equal(bad.paused, true)
})

test('<audio>: attributes, sources, loop, and silence after the page is gone', async () => {
  body.innerHTML = '<p>x</p><audio autoplay loop><source src="a.opus" type="audio/ogg; codecs=opus"><source src="b.mp3" type="audio/mpeg"></audio>'
  await inStep(assert)
  const audio = body.querySelector('audio')
  await wait()
  assert.equal(audio.currentSrc.endsWith('b.mp3'), true)
  assert.equal(audio.paused, false)
  sounds.at(-1).end()
  assert.equal(audio.paused, false)
  assert.equal(sounds.at(-1).log.at(-1), 'play 0')
  audio.remove()
  await wait(300)
  assert.equal(audio.paused, true)
  assert.equal(sounds.at(-1).log.at(-1), 'stop')
  body.innerHTML = '<audio preload="none" src="c.mp3"></audio>'
  const before = sounds.length
  await wait()
  assert.equal(sounds.length, before)
})
