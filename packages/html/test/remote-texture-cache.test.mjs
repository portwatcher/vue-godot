import assert from 'node:assert/strict'
import http from 'node:http'
import { register } from 'node:module'
import test from 'node:test'
import { reactive } from '@vue/runtime-core'

register(new URL('./godot-browser-loader.mjs', import.meta.url).href)

const {
  computeBoundedDimensions,
  computeCoverCropPlan,
  configureRemoteTextureConcurrency,
  DEFAULT_MAX_CONCURRENT_REMOTE_LOADS,
  fetchRemoteTexture,
  loadTexture,
} = await import('../dist/utils/textureLoader.js')
const cache = await import('../dist/utils/remoteTextureCache.js')
const { Img } = await import('../dist/components/Img.js')

// A local server that counts every request it gets.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const requests = []
const server = http.createServer((req, res) => {
  requests.push(req.url)
  const path = req.url.split('?')[0]
  setTimeout(
    () => {
      if (path === '/missing.png') {
        res.writeHead(404)
        res.end()
      } else if (path === '/not-an-image') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('hello')
      } else if (path.endsWith('.ktx')) {
        res.writeHead(200, { 'content-type': 'image/ktx' })
        res.end(Buffer.from('KTX-MOCK'))
      } else if (path.endsWith('.svg')) {
        res.writeHead(200, { 'content-type': 'image/svg+xml' })
        res.end('<svg viewBox="0 0 32 16"></svg>')
      } else {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(PNG)
      }
    },
    path === '/slow.png' ? 150 : 20,
  )
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

// The mocked @vue-godot/browser fetch hands requests to Node's fetch.
let throwFor = null
globalThis.__htmlTestFetchHandler = (url) => {
  if (throwFor && String(url).includes(throwFor)) {
    return Promise.reject(new TypeError('connection refused'))
  }
  return fetch(url)
}
test.after(() => {
  globalThis.__htmlTestFetchHandler = null
  server.close()
})

const count = (url) => requests.filter((entry) => entry === url).length
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function reset() {
  cache.clearRemoteTextureCache()
  cache.configureRemoteTextureCache(cache.DEFAULT_REMOTE_TEXTURE_CACHE_LIMITS)
  configureRemoteTextureConcurrency(DEFAULT_MAX_CONCURRENT_REMOTE_LOADS)
  requests.length = 0
  throwFor = null
  delete globalThis.__htmlTestImageDataSize
  delete globalThis.__htmlTestImageDimensions
  delete globalThis.__htmlTestImageCompressed
  delete globalThis.__htmlTestDecompressFails
  delete globalThis.__htmlTestGetRegionEmpty
}

// Render an <Img> and wait (up to 2 s, the requests are real) for its texture.
async function renderImg(props) {
  const render = Img.setup(props, { emit: () => {}, slots: {} })
  for (let waited = 0; waited < 2000; waited += 10) {
    const vnode = render()
    if (vnode.props.texture != null) return vnode
    await delay(10)
  }
  return render()
}

test('overlapping loads of one URL share one request and one texture', async () => {
  reset()
  const before = cache.getRemoteTextureCacheStats()
  const url = `${base}/one.png`
  const [a, b, c] = await Promise.all([
    fetchRemoteTexture(url),
    fetchRemoteTexture(url),
    loadTexture(url),
  ])
  assert.equal(count('/one.png'), 1)
  assert.ok(a)
  assert.equal(b, a)
  assert.equal(c, a)
  const after = cache.getRemoteTextureCacheStats()
  assert.equal(after.misses - before.misses, 1)
  assert.equal(after.shared - before.shared, 2)
  assert.equal(after.inFlight, 0)
})

test('a later load of the same URL comes from the cache', async () => {
  reset()
  const url = `${base}/two.png`
  const first = await fetchRemoteTexture(url)
  const hits = cache.getRemoteTextureCacheStats().hits
  const second = await fetchRemoteTexture(url)
  assert.equal(count('/two.png'), 1)
  assert.equal(second, first)
  assert.equal(cache.getRemoteTextureCacheStats().hits, hits + 1)
})

test('two <Img> components with one URL make one request', async () => {
  reset()
  const src = `${base}/portrait.png`
  const [first, second] = await Promise.all([
    renderImg({ src }),
    renderImg({ src }),
  ])
  const third = await renderImg({ src })
  assert.equal(count('/portrait.png'), 1)
  assert.ok(first.props.texture)
  assert.equal(second.props.texture, first.props.texture)
  assert.equal(third.props.texture, first.props.texture)
})

test('failed loads are not cached', async () => {
  reset()
  assert.equal(await fetchRemoteTexture(`${base}/missing.png`), null)
  assert.equal(await fetchRemoteTexture(`${base}/missing.png`), null)
  assert.equal(count('/missing.png'), 2)

  assert.equal(await fetchRemoteTexture(`${base}/not-an-image`), null)
  assert.equal(await fetchRemoteTexture(`${base}/not-an-image`), null)
  assert.equal(count('/not-an-image'), 2)

  // Overlapping failing loads still share their one request.
  const both = await Promise.all([
    fetchRemoteTexture(`${base}/missing.png`),
    fetchRemoteTexture(`${base}/missing.png`),
  ])
  assert.deepEqual(both, [null, null])
  assert.equal(count('/missing.png'), 3)

  // A thrown error reaches every waiting load and is not kept either.
  throwFor = '/down.png'
  const results = await Promise.allSettled([
    fetchRemoteTexture(`${base}/down.png`),
    fetchRemoteTexture(`${base}/down.png`),
  ])
  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected'],
  )
  throwFor = null
  assert.ok(await fetchRemoteTexture(`${base}/down.png`))
  assert.equal(count('/down.png'), 1)
  assert.equal(cache.getRemoteTextureCacheStats().entries, 1)
})

test('the least recently used texture leaves first when the count bound is reached', async () => {
  reset()
  cache.configureRemoteTextureCache({ maxEntries: 2 })
  const a = await fetchRemoteTexture(`${base}/a.png`)
  await fetchRemoteTexture(`${base}/b.png`)
  assert.equal(await fetchRemoteTexture(`${base}/a.png`), a) // a is now the most recent
  await fetchRemoteTexture(`${base}/c.png`) // drops b
  assert.equal(cache.getRemoteTextureCacheStats().entries, 2)
  assert.equal(await fetchRemoteTexture(`${base}/a.png`), a)
  await fetchRemoteTexture(`${base}/b.png`)
  assert.deepEqual(
    [count('/a.png'), count('/b.png'), count('/c.png')],
    [1, 2, 1],
  )
  assert.ok(cache.getRemoteTextureCacheStats().evictions >= 2)
})

test('the byte bound counts decoded sizes; a texture over the bound is not kept', async () => {
  reset()
  globalThis.__htmlTestImageDataSize = 1000
  cache.configureRemoteTextureCache({ maxBytes: 2500 })
  await fetchRemoteTexture(`${base}/x.png`)
  await fetchRemoteTexture(`${base}/y.png`)
  await fetchRemoteTexture(`${base}/z.png`)
  let stats = cache.getRemoteTextureCacheStats()
  assert.equal(stats.entries, 2)
  assert.equal(stats.bytes, 2000)
  await fetchRemoteTexture(`${base}/x.png`)
  assert.equal(count('/x.png'), 2) // x was evicted

  globalThis.__htmlTestImageDataSize = 3000
  assert.ok(await fetchRemoteTexture(`${base}/huge.png`))
  stats = cache.getRemoteTextureCacheStats()
  assert.equal(stats.entries, 2)
  assert.equal(stats.bytes, 2000)

  // Lowering a bound trims at once.
  cache.configureRemoteTextureCache({ maxBytes: 1000 })
  assert.equal(cache.getRemoteTextureCacheStats().entries, 1)
})

test('cacheKey replaces the URL for signed URLs whose query changes', async () => {
  reset()
  const first = await fetchRemoteTexture(`${base}/sig.png?s=1`, {
    cacheKey: 'portrait:7',
  })
  const second = await loadTexture(`${base}/sig.png?s=2`, {
    cacheKey: 'portrait:7',
  })
  assert.equal(second, first)
  assert.equal(count('/sig.png?s=1') + count('/sig.png?s=2'), 1)

  // Without a key the URL as given is the key.
  await fetchRemoteTexture(`${base}/sig.png?s=3`)
  await fetchRemoteTexture(`${base}/sig.png?s=4`)
  assert.equal(count('/sig.png?s=3') + count('/sig.png?s=4'), 2)

  // <Img cache-key> uses the same key.
  const vnode = await renderImg({
    src: `${base}/sig.png?s=5`,
    cacheKey: 'portrait:7',
  })
  assert.equal(vnode.props.texture, first)
  assert.equal(count('/sig.png?s=5'), 0)
})

test('clearing drops cached textures and keeps a cleared request from being stored', async () => {
  reset()
  const one = await fetchRemoteTexture(`${base}/k1.png`)
  await fetchRemoteTexture(`${base}/k2.png`)
  cache.clearRemoteTextureCache(`${base}/k1.png`)
  assert.notEqual(await fetchRemoteTexture(`${base}/k1.png`), one)
  await fetchRemoteTexture(`${base}/k2.png`)
  assert.deepEqual([count('/k1.png'), count('/k2.png')], [2, 1])

  cache.clearRemoteTextureCache()
  assert.equal(cache.getRemoteTextureCacheStats().entries, 0)
  await fetchRemoteTexture(`${base}/k2.png`)
  assert.equal(count('/k2.png'), 2)

  // Cleared while in flight: the waiting load still gets its texture, it is not
  // stored, and a load after the clear starts a new request.
  const pending = fetchRemoteTexture(`${base}/slow.png`)
  await delay(10)
  cache.clearRemoteTextureCache(`${base}/slow.png`)
  const fresh = fetchRemoteTexture(`${base}/slow.png`)
  const [old, current] = await Promise.all([pending, fresh])
  assert.ok(old)
  assert.ok(current)
  assert.notEqual(old, current)
  assert.equal(count('/slow.png'), 2)
  assert.equal(await fetchRemoteTexture(`${base}/slow.png`), current)
})

test('an evicted texture stays usable; the next load decodes a new one', async () => {
  reset()
  cache.configureRemoteTextureCache({ maxEntries: 1 })
  const shown = await fetchRemoteTexture(`${base}/shown.png`)
  await fetchRemoteTexture(`${base}/other.png`) // evicts shown
  assert.equal(shown.__mock, true) // the node's texture object is untouched
  const again = await fetchRemoteTexture(`${base}/shown.png`)
  assert.ok(again)
  assert.notEqual(again, shown)
  assert.equal(count('/shown.png'), 2)
})

test('maxEntries 0 keeps nothing but still shares requests in flight; bounds are checked', async () => {
  reset()
  cache.configureRemoteTextureCache({ maxEntries: 0 })
  const [a, b] = await Promise.all([
    fetchRemoteTexture(`${base}/zero.png`),
    fetchRemoteTexture(`${base}/zero.png`),
  ])
  assert.equal(b, a)
  await fetchRemoteTexture(`${base}/zero.png`)
  assert.equal(count('/zero.png'), 2)
  assert.equal(cache.getRemoteTextureCacheStats().entries, 0)

  assert.throws(() => cache.configureRemoteTextureCache({ maxEntries: -1 }), RangeError)
  assert.throws(() => cache.configureRemoteTextureCache({ maxBytes: 1.5 }), RangeError)
})

test('<Img> keeps the texture of its latest src when an older load finishes later', async () => {
  reset()
  const fast = `${base}/fast.png`
  const fastTexture = await fetchRemoteTexture(fast)
  const props = reactive({ src: `${base}/slow.png` })
  const render = Img.setup(props, { emit: () => {}, slots: {} })
  await delay(10)
  props.src = fast
  await delay(250) // the slow load has finished by now
  assert.equal(render().props.texture, fastTexture)
})

function setupImgWithEvents(props) {
  const events = []
  const render = Img.setup(props, {
    emit: (name, payload) => events.push([name, payload]),
    slots: {},
    attrs: {},
  })
  return { render, events }
}

async function until(predicate) {
  for (let waited = 0; waited < 2000 && !predicate(); waited += 10) await delay(10)
}

test('<Img> emits error and warns once without the query when a load fails', async (t) => {
  reset()
  const warn = t.mock.method(console, 'warn', () => {})
  const src = `${base}/missing.png?signature=SECRET-TOKEN&expires=1`
  const { events } = setupImgWithEvents({ src })
  await until(() => events.length > 0)
  assert.deepEqual(events, [['error', { src, error: null }]])
  assert.equal(warn.mock.callCount(), 1)
  const message = warn.mock.calls[0].arguments.join(' ')
  assert.match(message, /<Img> could not load http:\/\/127\.0\.0\.1:\d+\/missing\.png/)
  assert.doesNotMatch(message, /SECRET-TOKEN|signature|expires/)
})

test('<Img> error carries a thrown error; its URL query is not logged', async (t) => {
  reset()
  const warn = t.mock.method(console, 'warn', () => {})
  const src = `${base}/down.png?sig=SECRET-TOKEN`
  throwFor = '/down.png'
  const previous = globalThis.__htmlTestFetchHandler
  globalThis.__htmlTestFetchHandler = (url) =>
    Promise.reject(new TypeError(`connection refused for ${url}`))
  try {
    const { events } = setupImgWithEvents({ src })
    await until(() => events.length > 0)
    assert.equal(events.length, 1)
    assert.equal(events[0][0], 'error')
    assert.equal(events[0][1].src, src)
    assert.ok(events[0][1].error instanceof TypeError)
    const message = warn.mock.calls[0].arguments.join(' ')
    assert.match(message, /connection refused for http:\/\/127\.0\.0\.1:\d+\/down\.png/)
    assert.doesNotMatch(message, /SECRET-TOKEN|sig=/)
  } finally {
    globalThis.__htmlTestFetchHandler = previous
    throwFor = null
  }
})

test('<Img> emits error for a missing local file and not for a loaded image', async (t) => {
  reset()
  const warn = t.mock.method(console, 'warn', () => {})
  const missing = setupImgWithEvents({ src: 'res://__missing__.png' })
  await until(() => missing.events.length > 0)
  assert.deepEqual(missing.events, [['error', { src: 'res://__missing__.png', error: null }]])
  assert.match(warn.mock.calls[0].arguments.join(' '), /could not load res:\/\/__missing__\.png/)

  const loaded = setupImgWithEvents({ src: `${base}/fine.png` })
  await until(() => loaded.render().props.texture != null)
  await delay(20)
  assert.deepEqual(loaded.events, [])
  assert.equal(warn.mock.callCount(), 1)
})

test('remote textures resize proportionally to maxWidth/maxHeight and generate mipmaps', async () => {
  reset()
  assert.deepEqual(computeBoundedDimensions(768, 768, 400, 500), {
    width: 400,
    height: 400,
  })
  assert.deepEqual(computeBoundedDimensions(1000, 500, 400, 400), {
    width: 400,
    height: 200,
  })
  assert.equal(computeBoundedDimensions(200, 200, 400, 500), null)

  globalThis.__htmlTestImageDimensions = { width: 768, height: 768 }
  const resized = await fetchRemoteTexture(`${base}/large.png`, {
    maxWidth: 400,
    maxHeight: 500,
    mipmaps: true,
  })
  assert.ok(resized)
  assert.equal(resized._resized, true)
  assert.equal(resized._width, 400)
  assert.equal(resized._height, 400)
  assert.equal(resized._mipmaps, true)
  // Cache byte count reflects the downscaled image, not 768x768.
  assert.equal(cache.getRemoteTextureCacheStats().bytes, 400 * 400 * 4)

  // Different transform options on the same URL without cacheKey do not collide.
  const full = await fetchRemoteTexture(`${base}/large.png`)
  assert.ok(full)
  assert.notEqual(full, resized)
  assert.equal(full._width, 768)
  assert.equal(full._mipmaps, false)

  // <Img max-width max-height mipmaps> passes options through to loadTexture and sets mipmap texture_filter.
  const vnode = await renderImg({
    src: `${base}/card-portrait.png`,
    cacheKey: 'portrait:card-1',
    maxWidth: 400,
    maxHeight: 500,
    mipmaps: true,
  })
  assert.equal(vnode.props.texture._width, 400)
  assert.equal(vnode.props.texture._mipmaps, true)
  assert.equal(vnode.props.texture_filter, 4)

  const noMipVnode = await renderImg({
    src: `${base}/card-plain.png`,
    maxWidth: 400,
  })
  assert.equal(noMipVnode.props.texture_filter, undefined)
})

test('cacheKey encodes transform variants, clearRemoteTextureCache clears them by base key, and sub-1 bounds are ignored', async () => {
  reset()
  globalThis.__htmlTestImageDimensions = { width: 768, height: 768 }
  // Sub-1, zero, negative, and non-finite bounds must not shrink image to 1x1 or pollute cache key.
  assert.equal(computeBoundedDimensions(768, 768, 0.5, 0.5), null)
  assert.equal(computeBoundedDimensions(768, 768, -10, Infinity), null)
  const plainUrl = `${base}/bounds-norm.png`
  const baseTex = await fetchRemoteTexture(plainUrl)
  const invalidBoundsTex = await fetchRemoteTexture(plainUrl, {
    maxWidth: -10,
    maxHeight: Infinity,
  })
  const subOneTex = await fetchRemoteTexture(plainUrl, { maxWidth: 0.5 })
  assert.equal(invalidBoundsTex, baseTex, 'invalid bounds hit the same cache entry as unbounded URL')
  assert.equal(subOneTex, baseTex, 'sub-1 bounds hit the same cache entry as unbounded URL')
  assert.equal(cache.getRemoteTextureCacheStats().entries, 1)
  cache.clearRemoteTextureCache()

  const thumb = await fetchRemoteTexture(`${base}/var.png?sig=1`, {
    cacheKey: 'portrait:var',
    maxWidth: 200,
    mipmaps: true,
  })
  const full = await fetchRemoteTexture(`${base}/var.png?sig=2`, {
    cacheKey: 'portrait:var',
  })
  assert.ok(thumb && full)
  assert.notEqual(thumb, full, 'different transforms on one cacheKey must not collide')
  assert.equal(thumb._width, 200)
  assert.equal(full._width, 768)

  // Clearing by base cacheKey drops every transformed variant under it.
  cache.clearRemoteTextureCache('portrait:var')
  assert.equal(cache.getRemoteTextureCacheStats().entries, 0)

  // Clearing by plain URL also drops transformed entries and cancels in-flight transformed loads.
  const url = `${base}/transformed-clear.png`
  const t1 = await fetchRemoteTexture(url, { maxWidth: 300, mipmaps: true })
  assert.ok(t1)
  assert.equal(cache.getRemoteTextureCacheStats().entries, 1)
  cache.clearRemoteTextureCache(url)
  assert.equal(cache.getRemoteTextureCacheStats().entries, 0)

  const slowUrl = `${base}/slow.png`
  const pending = fetchRemoteTexture(slowUrl, { maxWidth: 300 })
  await delay(10)
  cache.clearRemoteTextureCache(slowUrl)
  const fresh = fetchRemoteTexture(slowUrl, { maxWidth: 300 })
  const [oldTex, newTex] = await Promise.all([pending, fresh])
  assert.ok(oldTex && newTex)
  assert.notEqual(oldTex, newTex)
})

test('remote texture concurrency caps simultaneous in-flight fetches', async () => {
  reset()
  configureRemoteTextureConcurrency(2)
  assert.throws(() => configureRemoteTextureConcurrency(0), RangeError)
  let currentInFlight = 0
  let peakInFlight = 0
  const previous = globalThis.__htmlTestFetchHandler
  globalThis.__htmlTestFetchHandler = async (url) => {
    currentInFlight += 1
    peakInFlight = Math.max(peakInFlight, currentInFlight)
    try {
      await delay(30)
      return await fetch(url)
    } finally {
      currentInFlight -= 1
    }
  }
  try {
    const textures = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        fetchRemoteTexture(`${base}/batch-${i}.png`),
      ),
    )
    assert.equal(textures.filter(Boolean).length, 6)
    assert.equal(peakInFlight, 2)
  } finally {
    globalThis.__htmlTestFetchHandler = previous
  }
})

test('computeCoverCropPlan crops to target aspect and never upscales', () => {
  assert.deepEqual(
    computeCoverCropPlan(1600, 2000, 400, 500, 'center top'),
    {
      crop: { x: 0, y: 0, width: 1600, height: 2000 },
      resize: { width: 400, height: 500 },
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1600, 1600, 400, 500, 'center top'),
    {
      crop: { x: 160, y: 0, width: 1280, height: 1600 },
      resize: { width: 400, height: 500 },
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1000, 2000, 400, 500, 'center top'),
    {
      crop: { x: 0, y: 0, width: 1000, height: 1250 },
      resize: { width: 400, height: 500 },
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1000, 2000, 400, 500, 'center bottom'),
    {
      crop: { x: 0, y: 750, width: 1000, height: 1250 },
      resize: { width: 400, height: 500 },
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1920, 1080, 400, 500, 'center top'),
    {
      crop: { x: 528, y: 0, width: 864, height: 1080 },
      resize: { width: 400, height: 500 },
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1920, 1080, 400, 500, 'left top'),
    {
      crop: { x: 0, y: 0, width: 864, height: 1080 },
      resize: { width: 400, height: 500 },
    },
  )
  // Small image: crops aspect ratio without upscaling.
  assert.deepEqual(
    computeCoverCropPlan(200, 400, 400, 500, 'center top'),
    {
      crop: { x: 0, y: 0, width: 200, height: 250 },
      resize: null,
    },
  )
  // Rounding edge cases with .5 dimensions at right/bottom anchor shift origin rather than shrinking crop.
  assert.deepEqual(
    computeCoverCropPlan(50, 99, 100, 200, 'right bottom'),
    {
      crop: { x: 0, y: 0, width: 50, height: 99 },
      resize: null,
    },
  )
  assert.deepEqual(
    computeCoverCropPlan(1, 2, 2, 3, 'right bottom'),
    {
      crop: { x: 0, y: 0, width: 1, height: 2 },
      resize: null,
    },
  )
  // Prototype keys fall back to centered crop instead of returning NaN.
  assert.deepEqual(
    computeCoverCropPlan(1000, 2000, 400, 500, 'top constructor'),
    {
      crop: { x: 0, y: 375, width: 1000, height: 1250 },
      resize: { width: 400, height: 500 },
    },
  )
  // Missing, non-finite, or sub-1 bounds/dimensions fall back to null.
  assert.equal(computeCoverCropPlan(1000, 2000, 400, undefined), null)
  assert.equal(computeCoverCropPlan(1000, 2000, undefined, 500), null)
  assert.equal(computeCoverCropPlan(0, 2000, 400, 500), null)
  assert.equal(computeCoverCropPlan(Infinity, 2000, 400, 500), null)
  assert.equal(computeCoverCropPlan(0.5, 2000, 400, 500), null)
})

test('fetchRemoteTexture decode-time cover crop isolates cache variants, shares equivalent crops, and accounts crop-only bytes', async () => {
  reset()
  globalThis.__htmlTestImageDimensions = { width: 1920, height: 1080 }

  const coverCenter = await fetchRemoteTexture(`${base}/wide.png?sig=1`, {
    cacheKey: 'portrait:wide',
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'center top',
    mipmaps: true,
  })
  assert.ok(coverCenter)
  assert.deepEqual(coverCenter._cropRect, {
    x: 528,
    y: 0,
    width: 864,
    height: 1080,
  })
  assert.equal(coverCenter._width, 400)
  assert.equal(coverCenter._height, 500)
  assert.equal(coverCenter._mipmaps, true)

  // Equivalent cropPosition forms share the exact cached texture with one HTTP fetch.
  const coverTopAlias = await fetchRemoteTexture(`${base}/wide.png?sig=1a`, {
    cacheKey: 'portrait:wide',
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'top',
    mipmaps: true,
  })
  const coverPercentAlias = await fetchRemoteTexture(`${base}/wide.png?sig=1b`, {
    cacheKey: 'portrait:wide',
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: '50% 0%',
    mipmaps: true,
  })
  assert.equal(coverTopAlias, coverCenter)
  assert.equal(coverPercentAlias, coverCenter)
  assert.equal(
    requests.filter((r) => r.startsWith('/wide.png')).length,
    1,
    'equivalent crop positions share one HTTP fetch',
  )

  const coverLeft = await fetchRemoteTexture(`${base}/wide.png?sig=2`, {
    cacheKey: 'portrait:wide',
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'left top',
    mipmaps: true,
  })
  assert.ok(coverLeft)
  assert.notEqual(coverLeft, coverCenter)
  assert.deepEqual(coverLeft._cropRect, {
    x: 0,
    y: 0,
    width: 864,
    height: 1080,
  })
  assert.equal(coverLeft._width, 400)
  assert.equal(coverLeft._height, 500)

  const contain = await fetchRemoteTexture(`${base}/wide.png?sig=3`, {
    cacheKey: 'portrait:wide',
    maxWidth: 400,
    maxHeight: 500,
    fit: 'contain',
    mipmaps: true,
  })
  assert.ok(contain)
  assert.notEqual(contain, coverCenter)
  assert.equal(contain._cropRect, null)
  assert.equal(contain._width, 400)
  assert.equal(contain._height, 225)

  // Clearing by base cacheKey removes every cover and contain variant.
  cache.clearRemoteTextureCache('portrait:wide')
  assert.equal(cache.getRemoteTextureCacheStats().entries, 0)

  // Crop-only (no resize): 200x400 cropped to 200x250 updates cache bytes accurately.
  globalThis.__htmlTestImageDimensions = { width: 200, height: 400 }
  const cropOnly = await fetchRemoteTexture(`${base}/small-tall.png`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'center top',
  })
  assert.ok(cropOnly)
  assert.equal(cropOnly._resized, false)
  assert.equal(cropOnly._width, 200)
  assert.equal(cropOnly._height, 250)
  assert.equal(cache.getRemoteTextureCacheStats().bytes, 200 * 250 * 4)

  // Tall 1:2 image with top anchor crops from y=0 and scales to 400x500.
  globalThis.__htmlTestImageDimensions = { width: 1000, height: 2000 }
  const tallCover = await fetchRemoteTexture(`${base}/tall.png`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'center top',
  })
  assert.ok(tallCover)
  assert.deepEqual(tallCover._cropRect, {
    x: 0,
    y: 0,
    width: 1000,
    height: 1250,
  })
  assert.equal(tallCover._width, 400)
  assert.equal(tallCover._height, 500)
})

test('compressed KTX images decompress before transforms, skip safely on failure, and guard empty get_region', async () => {
  reset()
  globalThis.__htmlTestImageDimensions = { width: 1000, height: 2000 }
  globalThis.__htmlTestImageCompressed = true

  const decompressed = await fetchRemoteTexture(`${base}/tex-ok.ktx`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'center top',
    mipmaps: true,
  })
  assert.ok(decompressed)
  assert.equal(decompressed._decompressed, true)
  assert.equal(decompressed._width, 400)
  assert.equal(decompressed._height, 500)
  assert.equal(decompressed._mipmaps, true)

  // Failed decompression skips crop/resize/mipmaps instead of throwing or returning empty texture.
  globalThis.__htmlTestDecompressFails = true
  const undecompressed = await fetchRemoteTexture(`${base}/tex-fail.ktx`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    mipmaps: true,
  })
  assert.ok(undecompressed)
  assert.equal(undecompressed._compressed, true)
  assert.equal(undecompressed._width, 1000)
  assert.equal(undecompressed._height, 2000)
  assert.equal(undecompressed._mipmaps, false)

  // Empty get_region() falls back to aspect-preserving contain bounds (250x500 for 1000x2000),
  // rather than stretching the uncropped image to coverPlan.resize (400x500).
  globalThis.__htmlTestImageCompressed = false
  globalThis.__htmlTestDecompressFails = false
  globalThis.__htmlTestGetRegionEmpty = true
  const guarded = await fetchRemoteTexture(`${base}/empty-region.png`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
  })
  assert.ok(guarded)
  assert.equal(guarded._width, 250)
  assert.equal(guarded._height, 500)
})

test('remote SVG with fit="cover" re-rasterizes at cover scale before cropping', async () => {
  reset()
  globalThis.__htmlTestImageDimensions = { width: 32, height: 16 }
  const svgCover = await fetchRemoteTexture(`${base}/icon.svg`, {
    maxWidth: 400,
    maxHeight: 500,
    fit: 'cover',
    cropPosition: 'center top',
  })
  assert.ok(svgCover)
  assert.equal(svgCover._scale, 31.25)
  assert.equal(svgCover._width, 400)
  assert.equal(svgCover._height, 500)
  assert.deepEqual(svgCover._cropRect, {
    x: 300,
    y: 0,
    width: 400,
    height: 500,
  })
})

test('<Img decodeFit="cover"> binds exact-ratio textures directly, falls back on empty cropPosition, and honors explicit cropPosition', async () => {
  reset()
  globalThis.__htmlTestImageDimensions = { width: 1000, height: 2000 }
  const vnode = await renderImg({
    src: `${base}/img-cover.png`,
    maxWidth: 400,
    maxHeight: 500,
    decodeFit: 'cover',
    cropPosition: '',
    mipmaps: true,
    style: {
      width: '200px',
      height: '250px',
      objectFit: 'cover',
      objectPosition: 'center top',
    },
  })
  const shown = vnode.props.texture
  assert.ok(shown)
  // Exact 4:5 decoded texture binds directly without wrapping in an extra AtlasTexture.
  assert.equal(shown.__kind, 'buffer')
  assert.equal(vnode.props.onResized, undefined)
  assert.deepEqual(shown._cropRect, {
    x: 0,
    y: 0,
    width: 1000,
    height: 1250,
  })
  assert.equal(shown._width, 400)
  assert.equal(shown._height, 500)
  assert.equal(shown._mipmaps, true)

  // Explicit cropPosition prop overrides style.objectPosition.
  globalThis.__htmlTestImageDimensions = { width: 1920, height: 1080 }
  const overrideVnode = await renderImg({
    src: `${base}/img-override.png`,
    maxWidth: 400,
    maxHeight: 500,
    decodeFit: 'cover',
    cropPosition: 'left top',
    style: {
      width: '200px',
      height: '250px',
      objectFit: 'cover',
      objectPosition: 'right bottom',
    },
  })
  assert.equal(overrideVnode.props.texture.__kind, 'buffer')
  assert.deepEqual(overrideVnode.props.texture._cropRect, {
    x: 0,
    y: 0,
    width: 864,
    height: 1080,
  })
})
