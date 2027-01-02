import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'

const { body } = document
const wait = (time = 15) => new Promise((done) => setTimeout(done, time))
const source = { width: 1200, height: 800 }
let requests = []
beforeEach(() => {
  requests = []
  body.replaceChildren()
  document.setEnvironment(ENVIRONMENT)
  document.platform = {
    loadImage: async (url, fit) => {
      const request = { url, texture: { url }, released: 0 }
      requests.push(request)
      await Promise.resolve()
      if (url.includes('bad')) throw new Error('no picture')
      request.fit = fit(source)
      return { texture: request.texture, ...source, release: () => request.released++ }
    },
  }
})
const image = (html) => {
  body.innerHTML = html
  host.flush()
  return body.querySelector('img')
}
const box = (element, x, y, width, height) => {
  host.rects.set(element._id, { x, y, width, height })
  host.metrics.set(element._id, { offset: { x, y, width, height } })
}

test('img: load, size, texture, change and removal', async () => {
  const img = image('<img src="a.png">')
  box(img, 0, 0, 120, 80)
  const log = []
  img.addEventListener('load', () => log.push(img.currentSrc))
  assert.equal(img.complete, false)
  await wait()
  assert.deepEqual([log, img.complete, img.naturalWidth, img.naturalHeight], [['a.png'], true, 1200, 800])
  // 120 CSS pixels at 2 physical pixels each.
  assert.deepEqual(requests[0].fit, { width: 240, height: 160 })
  assert.equal(host.textures.get(img._id), requests[0].texture)
  assert.deepEqual(host.batch.nodes.get(img._id).natural, [1200, 800])
  img.src = 'b.png'
  img.src = 'c.png'
  await wait()
  assert.deepEqual([requests.map(({ url }) => url), requests[0].released], [['a.png', 'c.png'], 1])
  // Back in the document, the picture is still there.
  img.remove()
  body.append(img)
  await wait()
  assert.equal(host.textures.get(img._id), requests[1].texture)
  assert.equal(requests.length, 2)
  await inStep(assert)
})

test('img: error, decode() and a late answer', async () => {
  const img = image('<img src="bad.png">')
  const log = []
  img.onerror = (event) => (event.preventDefault(), log.push('error'))
  await assert.rejects(img.decode(), { name: 'EncodingError' })
  assert.deepEqual([log, img.complete, img.naturalWidth], [['error'], true, 0])
  const alone = new globalThis.Image(30, 20)
  alone.src = 'x.png'
  await alone.decode()
  assert.deepEqual([alone.width, alone.naturalWidth, requests.at(-1).fit], [30, 1200, null])
  img.src = 'late.png'
  await Promise.resolve()
  img.removeAttribute('src')
  await wait()
  assert.deepEqual([requests.at(-1).url, requests.at(-1).released, host.textures.size], ['late.png', 1, 0])
})

test('img: srcset by density and by width', async () => {
  const density = image('<img src="1.png" srcset="2.png 2x, 3.png 3x">')
  await wait()
  assert.deepEqual([requests.at(-1).url, density.naturalWidth], ['2.png', 600])
  const sized = image('<img sizes="(min-width: 600px) 50vw, calc(100vw - 12px)" srcset="s.png 400w, m.png 800w, l.png 1600w" src="s.png">')
  await wait()
  assert.equal(requests.at(-1).url, 'm.png')
  document.setEnvironment({ ...ENVIRONMENT, width: 1400 })
  await wait()
  assert.equal(requests.at(-1).url, 'l.png')
  assert.equal(sized.currentSrc, 'l.png')
  document.setEnvironment({ ...ENVIRONMENT, pixelRatio: 1 })
  await wait()
  assert.equal(requests.at(-1).url, 's.png')
})

test('img: a larger place loads a larger picture', async () => {
  const img = image('<img src="a.png">')
  box(img, 0, 0, 120, 80)
  await wait()
  document.setEnvironment({ ...ENVIRONMENT, width: 420 })
  await wait()
  assert.equal(requests.length, 1)
  box(img, 0, 0, 240, 160)
  document.setEnvironment({ ...ENVIRONMENT, width: 430 })
  await wait()
  assert.deepEqual(requests.map(({ fit }) => fit.width), [240, 480])
})

test('img: lazy pictures load near the screen', async () => {
  const [near, far, hidden] = (image('<img loading="lazy" src="near.png"><img loading="lazy" src="far.png"><img loading="lazy" src="hidden.png">'), body.children)
  box(near, 0, 1500, 10, 10)
  box(far, 0, 5000, 10, 10)
  await wait()
  host.look()
  await wait()
  assert.deepEqual(requests.map(({ url }) => url), ['near.png'])
  assert.equal(hidden.naturalWidth, 0)
  box(far, 0, 900, 10, 10)
  host.look()
  await wait()
  assert.deepEqual(requests.map(({ url }) => url), ['near.png', 'far.png'])
})

test('IntersectionObserver: thresholds, root and margins', async () => {
  body.innerHTML = '<div><p></p></div>'
  host.flush()
  const [root, target] = [body.firstChild, body.querySelector('p')]
  box(root, 0, 100, 100, 100)
  box(target, 0, 250, 100, 100)
  const seen = []
  const observer = new globalThis.IntersectionObserver((entries) => seen.push(...entries), { root, rootMargin: '0px 0px 10%', threshold: [0, 0.5] })
  observer.observe(target)
  await wait()
  for (const y of [250, 185, 180, 125, 300]) {
    box(target, 0, y, 100, 100)
    host.look()
  }
  assert.deepEqual(seen.map((e) => [e.isIntersecting, e.intersectionRatio]), [[false, 0], [true, 0.25], [true, 0.85], [false, 0]])
  const [, { boundingClientRect, intersectionRect, rootBounds }] = seen
  assert.deepEqual([boundingClientRect, intersectionRect, rootBounds].map((r) => [r.x, r.y, r.width, r.height]), [[0, 185, 100, 100], [0, 185, 100, 25], [0, 100, 100, 110]])
  observer.disconnect()
  host.flush()
  assert.equal(host.batch.watched.size, 0)
  box(target, 0, 150, 100, 100)
  host.look()
  assert.equal(seen.length, 4)
})

test('IntersectionObserver: a target outside of the document, and one that goes and comes back', async () => {
  const seen = []
  const observer = new globalThis.IntersectionObserver((entries) => seen.push(...entries.map((e) => [e.target.id, e.isIntersecting])))
  const [target, other] = ['a', 'b'].map((id) => Object.assign(document.createElement('div'), { id }))
  observer.observe(target)
  await wait(30)
  assert.deepEqual(seen, [['a', false]])
  const insert = async () => {
    body.append(target)
    await wait()
    box(target, 0, 0, 10, 10)
    host.look()
  }
  await insert()
  assert.deepEqual(seen, [['a', false], ['a', true]])
  // A move is no news.
  body.append(other)
  await insert()
  assert.equal(seen.length, 2)
  target.remove()
  host.look()
  host.look()
  assert.deepEqual(seen.slice(2), [['a', false]])
  await insert()
  assert.deepEqual(seen.slice(3), [['a', true]])
  assert.deepEqual(host.batch.unknown, [])
  observer.disconnect()
})

test('IntersectionObserver: one event for many observers, and a callback that stops another one', async () => {
  body.innerHTML = '<div></div><div></div><div></div>'
  host.flush()
  const calls = []
  const observers = [...body.children].map((target, index) => {
    box(target, 0, 0, 10, 10)
    const observer = new globalThis.IntersectionObserver(([entry]) => {
      calls.push([index, entry.isIntersecting])
      if (index === 1) observers[2].disconnect()
      if (index === 0) throw new Error('on purpose')
    })
    observer.observe(target)
    return observer
  })
  await wait()
  let events = 0
  const { send } = host
  host.send = (event) => (events++, send.call(host, event))
  const errors = []
  const { error } = console
  console.error = (...values) => errors.push(values)
  host.look()
  console.error = error
  delete host.send
  assert.equal(events, 1)
  assert.equal(errors.length, 1)
  assert.deepEqual(calls, [[0, true], [1, true]])
  for (const observer of observers) observer.disconnect()
})

test('ResizeObserver: an element that is inserted later, and again', async () => {
  const element = document.createElement('div')
  const seen = []
  const observer = new globalThis.ResizeObserver(([entry]) => seen.push(entry.contentRect.width))
  observer.observe(element)
  const listens = () => host.listened.has(`${element._id} resize`)
  const resize = (width) => host.send({ type: 'resize', target: element._id, borderBox: [width, 1], contentBox: { x: 0, y: 0, width, height: 1 } })
  body.append(element)
  await wait()
  assert.equal(listens(), true)
  resize(10)
  element.remove()
  host.listened.clear()
  body.append(element)
  await wait()
  assert.equal(listens(), true)
  // The engine repeats the size for a second observer. The first one has it already.
  const second = []
  const other = new globalThis.ResizeObserver(([entry]) => second.push(entry.contentRect.width))
  other.observe(element)
  resize(10)
  assert.deepEqual([seen, second], [[10], [10]])
  other.disconnect()
  observer.disconnect()
  assert.equal(listens(), false)
  resize(20)
  assert.deepEqual(seen, [10])
})

test('godot-view shows a control as long as it is in the document', async () => {
  const view = document.createElement('godot-view')
  const control = {}
  view.control = control
  body.append(view)
  await wait()
  assert.equal(host.controls.get(view._id), control)
  view.remove()
  host.flush()
  assert.equal(host.controls.size, 0)
  body.append(view)
  view.control = null
  await wait()
  assert.equal(host.controls.size, 0)
  await inStep(assert)
})

test('img: addresses that are not of the web stay as they are', async () => {
  for (const url of ['res://logo.png', 'user://logo.png', 'data:image/png;base64,AAAA']) {
    const img = image(`<img src="${url}">`)
    assert.equal(img.src, url)
    await wait()
    assert.equal(requests.at(-1).url, url)
  }
})

test('img: the same address again after an error, and back from the cache without a second load event', async () => {
  let online = false
  const { loadImage } = document.platform
  document.platform.loadImage = (url, fit) => loadImage(online ? url : 'bad', fit)
  const img = image('<img src="a.png">')
  const log = []
  for (const type of ['load', 'error']) img.addEventListener(type, (event) => (event.preventDefault(), log.push(type)))
  await wait()
  online = true
  img.src = 'a.png'
  await wait()
  assert.deepEqual([log, img.naturalWidth], [['error', 'load'], 1200])
  img.remove()
  await wait()
  assert.deepEqual([requests[1].released, img.naturalWidth, img.complete], [1, 1200, true])
  body.append(img)
  await wait()
  assert.deepEqual([log.length, requests.length, host.textures.get(img._id) === requests[2].texture], [2, 3, true])
})

test('img: the alt text stands in for a picture that is missing', async () => {
  const img = image('<img src="bad.png" alt="A cat">')
  const shown = () => (host.flush(), host.batch.nodes.get(img._id).fallback ?? null)
  // Not while it loads.
  assert.equal(shown(), null)
  await wait()
  assert.equal(shown(), 'A cat')
  img.alt = 'A dog'
  assert.equal(shown(), 'A dog')
  img.alt = ''
  assert.equal(shown(), null)
  img.alt = 'A dog'
  // The node of the engine is a new one after this.
  img.remove()
  body.append(img)
  assert.equal(shown(), 'A dog')
  await wait()
  assert.equal(shown(), 'A dog')
  img.src = 'a.png'
  await wait()
  assert.deepEqual([shown(), img.naturalWidth], [null, 1200])
  img.removeAttribute('src')
  await wait()
  assert.equal(shown(), 'A dog')
  await inStep(assert)
})

test('new textures come a few in each frame', async () => {
  const { perFrame } = await import('../dist/env.js')
  let frame = null
  const upload = perFrame(100, (callback) => (frame = callback))
  const done = []
  const add = (name, cost) => void upload(cost).then(() => done.push(name))
  const next = async () => {
    frame?.()
    await task(0)
    return done.splice(0).join(' ')
  }
  for (const [name, cost] of [['a', 40], ['b', 40], ['c', 40], ['d', 300], ['e', 10], ['f', 90]]) add(name, cost)
  await task(0)
  assert.equal(done.splice(0).join(' '), 'a b')
  // One that is too large for any frame has one for itself, and nothing overtakes it.
  assert.deepEqual([await next(), await next(), await next(), await next()], ['c', 'd', 'e f', ''])
  add('g', 500)
  assert.equal(await next(), 'g')
})

test('a background loads its picture and lets it go', async () => {
  const { loadImage } = document.platform
  const waiting = []
  const released = []
  document.platform.loadImage = (url, fit) => new Promise((resolve) => {
    waiting.push({ url, size: fit({ width: 400, height: 100 }), answer: (texture) => resolve({ texture, width: 400, height: 100, release: () => released.push(texture) }) })
  })
  host.onBackdrop({ id: 9, url: '/cover.jpg', width: 100, height: 50 })
  assert.equal(waiting[0].url, '/cover.jpg')
  assert.deepEqual(waiting[0].size, { width: 200, height: 50 })
  host.onBackdrop({ id: 9, url: '/cover.jpg', width: 0, height: 0 })
  assert.equal(waiting[1].size, null)
  waiting[1].answer('large')
  await new Promise(setImmediate)
  waiting[0].answer('small')
  await new Promise(setImmediate)
  assert.deepEqual(host.backdrops.get(9), { texture: 'large', width: 400, height: 100 })
  assert.deepEqual(released, ['small'])
  host.onBackdrop({ id: 9, url: null, width: 0, height: 0 })
  assert.deepEqual([host.backdrops.size, released], [0, ['small', 'large']])
  document.platform.loadImage = loadImage
})

test('the address of a picture is the one that the parser gives', () => {
  const image = document.createElement('img')
  for (const url of [
    'https://cdn.example.com/a/b-1_2.jpg', 'https://cdn.example.com/a.jpg?w=80&h=2', 'http://example.com:8080/a.jpg', 'http://example.com:80/a.jpg', 'https://example.com:443/a',
    'https://cdn.example.com/a/../b.jpg', 'https://cdn.example.com/../b.jpg', 'https://cdn.example.com/a/./b.jpg', 'https://cdn.example.com/.a', 'https://cdn.example.com/a b.jpg',
    'https://CDN.example.com/a.jpg', 'https://cdn.example.com', 'https://1.2.3/a.jpg', 'https://cdn.example.com/a/%2e%2e/b.jpg', 'https://cdn.example.com/ü.jpg', 'https://cdn.example.com/a.jpg?q="1"',
  ]) {
    image.setAttribute('src', url)
    assert.equal(image.src, new URL(url).href)
  }
})
