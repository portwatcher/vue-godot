import type { ImageTexture } from 'godot'

/**
 * In-memory cache of decoded remote textures for one run.
 *
 * - Loads of one key that overlap share one request.
 * - Decoded textures are kept, least recently used first out, within a count
 *   and a byte bound.
 * - Failed loads (HTTP error, unknown format, decode error, thrown error) are
 *   not kept: the next load requests the URL again.
 *
 * Eviction and clearing only drop the cache's own reference. A texture that a
 * node still shows stays valid (Godot keeps a `Texture2D` alive while it is
 * referenced); a later load of the same key downloads and decodes a new
 * texture object.
 */

export interface RemoteTextureCacheOptions {
  /** Most textures kept. `0` keeps none; loads in flight are still shared. */
  maxEntries?: number
  /** Most decoded bytes kept, summed from `Image.get_data_size()`. A texture larger than this is not kept. */
  maxBytes?: number
}

export interface RemoteTextureCacheStats {
  entries: number
  bytes: number
  maxEntries: number
  maxBytes: number
  /** Loads served from the cache. */
  hits: number
  /** Loads that started a request. */
  misses: number
  /** Loads that joined a request already in flight. */
  shared: number
  /** Requests in flight now. */
  inFlight: number
  /** Textures dropped to stay within the bounds. */
  evictions: number
}

/** A decoded texture and its size in bytes, as the loader hands it to the cache. */
export interface DecodedRemoteTexture {
  texture: ImageTexture
  bytes: number
}

export const DEFAULT_REMOTE_TEXTURE_CACHE_LIMITS: Readonly<
  Required<RemoteTextureCacheOptions>
> = Object.freeze({ maxEntries: 256, maxBytes: 64 * 1024 * 1024 })

interface InFlightLoad {
  promise: Promise<ImageTexture | null>
  /** False once the cache was cleared for this key while the request ran. */
  store: boolean
}

let limits: Required<RemoteTextureCacheOptions> = {
  ...DEFAULT_REMOTE_TEXTURE_CACHE_LIMITS,
}
const entries = new Map<string, DecodedRemoteTexture>()
const inFlight = new Map<string, InFlightLoad>()
let totalBytes = 0
const counters = { hits: 0, misses: 0, shared: 0, evictions: 0 }

function checkLimit(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `[vue-godot/html] remote texture cache ${name} must be a non-negative integer, got ${value}`,
    )
  }
  return value
}

function remove(key: string): void {
  const entry = entries.get(key)
  if (!entry) return
  entries.delete(key)
  totalBytes -= entry.bytes
}

function trim(): void {
  // Map iteration order is insertion order and a hit re-inserts its key, so
  // the first key is the least recently used one.
  for (const key of entries.keys()) {
    if (entries.size <= limits.maxEntries && totalBytes <= limits.maxBytes) {
      break
    }
    remove(key)
    counters.evictions++
  }
}

function store(key: string, decoded: DecodedRemoteTexture): void {
  remove(key)
  if (limits.maxEntries === 0 || decoded.bytes > limits.maxBytes) return
  entries.set(key, decoded)
  totalBytes += decoded.bytes
  trim()
}

/** Set the cache bounds; textures over the new bounds are dropped at once. */
export function configureRemoteTextureCache(
  options: RemoteTextureCacheOptions,
): void {
  limits = {
    maxEntries: checkLimit(
      'maxEntries',
      options.maxEntries ?? limits.maxEntries,
    ),
    maxBytes: checkLimit('maxBytes', options.maxBytes ?? limits.maxBytes),
  }
  trim()
}

/**
 * Drop one cached texture (by its cache key: the URL, or the `cacheKey` it
 * was loaded with) or all of them. A request in flight for a cleared key
 * still resolves for the loads that wait on it, but its texture is not kept,
 * and new loads start a new request.
 */
export function clearRemoteTextureCache(key?: string): void {
  if (key === undefined) {
    entries.clear()
    totalBytes = 0
    for (const load of inFlight.values()) load.store = false
    inFlight.clear()
    return
  }
  const variantPrefix = `${key}\0`
  const matches = function (candidate: string): boolean {
    return candidate === key || candidate.startsWith(variantPrefix)
  }
  for (const existing of [...entries.keys()]) {
    if (matches(existing)) {
      remove(existing)
    }
  }
  for (const [runningKey, load] of [...inFlight.entries()]) {
    if (matches(runningKey)) {
      load.store = false
      inFlight.delete(runningKey)
    }
  }
}

export function getRemoteTextureCacheStats(): RemoteTextureCacheStats {
  return {
    entries: entries.size,
    bytes: totalBytes,
    maxEntries: limits.maxEntries,
    maxBytes: limits.maxBytes,
    hits: counters.hits,
    misses: counters.misses,
    shared: counters.shared,
    inFlight: inFlight.size,
    evictions: counters.evictions,
  }
}

/**
 * Return the cached texture for `key`, join the request in flight for it, or
 * start `load()`. `load` resolves to `null` (or throws) when the image cannot
 * be used; such results reach every waiting load but are not kept.
 */
export function loadThroughRemoteTextureCache(
  key: string,
  load: () => Promise<DecodedRemoteTexture | null>,
): Promise<ImageTexture | null> {
  const cached = entries.get(key)
  if (cached) {
    entries.delete(key)
    entries.set(key, cached)
    counters.hits++
    return Promise.resolve(cached.texture)
  }
  const running = inFlight.get(key)
  if (running) {
    counters.shared++
    return running.promise
  }
  counters.misses++
  const record: InFlightLoad = { promise: Promise.resolve(null), store: true }
  // Registered before load() runs, so even a synchronous throw cleans up.
  inFlight.set(key, record)
  record.promise = (async () => {
    try {
      const decoded = await load()
      if (decoded && record.store) store(key, decoded)
      return decoded ? decoded.texture : null
    } finally {
      if (inFlight.get(key) === record) inFlight.delete(key)
    }
  })()
  return record.promise
}
