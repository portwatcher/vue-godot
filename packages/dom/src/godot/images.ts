import { DirAccess, Expression, FileAccess, Image, ImageTexture, PackedByteArray, ResourceLoader, Texture2D, WorkerThreadPool } from 'godot'
import { digestSync, GodotTextEncoder } from '@vue-godot/browser'
import { nextFrame } from '../env.js'
import type { LoadedImage, Platform, Size } from '../platform.js'

export interface ImageLoaderOptions {
  /** Maps the address of a picture, for example `/logo.png` to `res://assets/logo.png`. */
  resolve?(url: string): string
  /** Decoded pictures that nobody shows are kept up to this limit. Default 64 MiB. */
  maxBytes?: number
  /** Downloads and decodes that run at the same time. Default 6. */
  concurrency?: number
  /** Files kept for the next start, as long as `Cache-Control` allows. 0 keeps none. Default 128 MiB. */
  diskBytes?: number
  /** Default `user://image-cache`. */
  directory?: string
}

interface Entry {
  texture: Texture2D
  source: Size
  bytes: number
  users: number
}

type Format = 'png' | 'jpg' | 'webp' | 'bmp' | 'svg'

function formatOf(bytes: Uint8Array): Format | null {
  const is = (at: number, ...values: number[]): boolean => values.every((value, index) => bytes[at + index] === value)
  if (is(0, 0x89, 0x50, 0x4e, 0x47)) return 'png'
  if (is(0, 0xff, 0xd8, 0xff)) return 'jpg'
  if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'
  if (is(0, 0x42, 0x4d)) return 'bmp'
  return /<svg[\s>]/.test(ascii(bytes, 1024)) ? 'svg' : null
}
function ascii(bytes: Uint8Array, count: number): string {
  return String.fromCharCode(...bytes.subarray(0, count))
}

function svgSize(bytes: Uint8Array): Size {
  const tag = /<svg[^>]*>/.exec(ascii(bytes, 4096))?.[0] ?? ''
  const attribute = (name: string): string => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1] ?? ''
  const [, , boxWidth = 0, boxHeight = 0] = attribute('viewBox').trim().split(/[\s,]+/).map(Number)
  const length = (name: string): number => (/^[\d.]+(px)?$/.test(attribute(name)) ? parseFloat(attribute(name)) : 0)
  const [width, height] = [length('width'), length('height')]
  const ratio = boxWidth && boxHeight ? boxWidth / boxHeight : 2
  return { width: width || (height ? height * ratio : boxWidth || 300), height: height || (width ? width / ratio : boxHeight || 150) }
}

// A native task needs a `Callable` of a native method. JavaScript cannot make one, but an expression can.
let expression: Expression | null = null
/** Calls a method of `image` on a worker thread, so a large picture does not stop the frame. */
async function onWorker(image: Image, method: string, ...values: unknown[]): Promise<void> {
  if (!expression) {
    expression = new Expression()
    expression.parse('pool.add_task(Callable(image, method).bindv(values))', ['pool', 'image', 'method', 'values'])
  }
  const task = Number(expression.execute([WorkerThreadPool, image, method, values]))
  if (expression.has_execute_failed()) throw new Error(expression.get_error_text())
  while (!WorkerThreadPool.is_task_completed(task)) await new Promise<void>((done) => nextFrame(done))
  WorkerThreadPool.wait_for_task_completion(task)
}

/** Files under a hash of the address. The name also has the end of the life and the size. */
class DiskCache {
  private files: Map<string, { name: string; expires: number; size: number }> | null = null
  constructor(
    private readonly directory: string,
    private readonly limit: number,
  ) {}

  private list(): Map<string, { name: string; expires: number; size: number }> {
    if (this.files) return this.files
    this.files = new Map()
    if (!DirAccess.dir_exists_absolute(this.directory)) DirAccess.make_dir_recursive_absolute(this.directory)
    const names = DirAccess.get_files_at(this.directory)
    for (let index = 0; index < names.size(); index++) {
      const name = String(names.get(index))
      const [key, expires, size] = name.split('-')
      if (Number(expires) > Date.now()) this.files.set(key, { name, expires: Number(expires), size: Number(size) })
      else DirAccess.remove_absolute(`${this.directory}/${name}`)
    }
    return this.files
  }
  private drop(key: string): void {
    const file = this.list().get(key)
    if (!file) return
    this.list().delete(key)
    DirAccess.remove_absolute(`${this.directory}/${file.name}`)
  }
  read(url: string): Uint8Array | null {
    if (!this.limit) return null
    const key = hash(url)
    const file = this.list().get(key)
    if (!file) return null
    const bytes = file.expires > Date.now() ? readFile(`${this.directory}/${file.name}`) : null
    if (bytes?.length === file.size) return bytes
    this.drop(key)
    return null
  }
  write(url: string, bytes: Uint8Array, control: string): void {
    const age = /no-store|no-cache/i.test(control) ? 0 : Number(/max-age=(\d+)/i.exec(control)?.[1] ?? 0)
    if (!this.limit || !age || bytes.length > this.limit / 4) return
    const key = hash(url)
    this.drop(key)
    const files = this.list()
    let total = bytes.length
    for (const { size } of files.values()) total += size
    for (const [old, { size }] of [...files].sort(([, a], [, b]) => a.expires - b.expires)) {
      if (total <= this.limit) break
      total -= size
      this.drop(old)
    }
    const expires = Date.now() + age * 1000
    const name = `${key}-${expires}-${bytes.length}`
    const file = FileAccess.open(`${this.directory}/${name}`, FileAccess.ModeFlags.WRITE)
    if (!file) return
    file.store_buffer(PackedByteArray.fromTypedArray(bytes))
    file.close()
    files.set(key, { name, expires, size: bytes.length })
  }
}

/** The address can hold a signature, so its hash names the file. */
function hash(text: string): string {
  const digest = new Uint8Array(digestSync('SHA-256', new GodotTextEncoder().encode(text)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function readFile(path: string): Uint8Array | null {
  const bytes = FileAccess.get_file_as_bytes(path)
  return bytes.size() ? new Uint8Array(bytes.to_array_buffer()) : null
}

/**
 * `platform.loadImage` for Godot: downloads with `fetch`, decodes on a worker thread, halves the
 * picture until it is just larger than its place on the screen, and keeps the result.
 */
export function createImageLoader(options: ImageLoaderOptions = {}): NonNullable<Platform['loadImage']> & { clear(): void; readonly bytes: number } {
  const { resolve = (url: string) => url, maxBytes = 64 << 20, concurrency = 6, diskBytes = 128 << 20, directory = 'user://image-cache' } = options
  const disk = new DiskCache(directory, diskBytes)
  /** Address, then level. The order of the addresses is the order of their use. */
  const cache = new Map<string, Map<number, Entry>>()
  const running = new Map<string, Promise<unknown>>()
  const queue: (() => void)[] = []
  let [active, total] = [0, 0]

  const trim = (limit: number): void => {
    for (const [url, levels] of cache) {
      for (const [level, entry] of levels) {
        if (total <= limit) return
        if (entry.users) continue
        levels.delete(level)
        total -= entry.bytes
      }
      if (!levels.size) cache.delete(url)
    }
  }
  const use = (url: string, entry: Entry): LoadedImage => {
    const levels = cache.get(url)
    if (levels) {
      cache.delete(url)
      cache.set(url, levels)
    }
    entry.users++
    let held = true
    return {
      texture: entry.texture,
      width: entry.source.width,
      height: entry.source.height,
      release: () => {
        if (held) entry.users--
        held = false
        trim(maxBytes)
      },
    }
  }
  /** 0 is the full size, each level halves it. A vector picture also has negative levels. */
  const levelFor = (source: Size, wanted: Size | null, vector: boolean): number => {
    if (!wanted) return 0
    const scale = Math.max(wanted.width / source.width, wanted.height / source.height)
    return Math.max(vector ? -4 : 0, Math.floor(-Math.log2(scale) + 1e-3))
  }
  const cached = (url: string, fit: (source: Size) => Size | null): Entry | null => {
    const levels = cache.get(url)
    if (!levels) return null
    const [{ source }] = levels.values()
    const wanted = levelFor(source, fit(source), [...levels.keys()].some((level) => level < 0))
    // The closest one that is large enough.
    const level = [...levels.keys()].filter((entry) => entry <= wanted).sort((a, b) => b - a)[0]
    return level === undefined ? null : (levels.get(level) ?? null)
  }

  const download = async (url: string): Promise<Uint8Array> => {
    const known = disk.read(url)
    if (known) return known
    const response = await (globalThis as unknown as { fetch(url: string): Promise<FetchAnswer> }).fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status} for a picture`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (/^https?:/i.test(url)) disk.write(url, bytes, response.headers.get('cache-control') ?? '')
    return bytes
  }
  const decode = async (url: string, fit: (source: Size) => Size | null): Promise<[number, Entry]> => {
    const path = resolve(url)
    if (path.startsWith('res://') && ResourceLoader.exists(path)) {
      const texture = ResourceLoader.load(path)
      if (!(texture instanceof Texture2D)) throw new Error('The resource is not a picture')
      // Godot has it in its own cache and in its own format.
      return [0, { texture, source: { width: texture.get_width(), height: texture.get_height() }, bytes: 0, users: 0 }]
    }
    const bytes = /^(res|user):/.test(path) ? readFile(path) : await download(path)
    const format = bytes && formatOf(bytes)
    if (!format) throw new Error('The picture has no known format')
    const image = new Image()
    const data = PackedByteArray.fromTypedArray(bytes)
    let source: Size
    let level = 0
    if (format === 'svg') {
      source = svgSize(bytes)
      level = levelFor(source, fit(source), true)
      await onWorker(image, 'load_svg_from_buffer', data, 2 ** -level)
    } else await onWorker(image, `load_${format}_from_buffer`, data)
    if (image.is_empty()) throw new Error('The picture is broken')
    source = format === 'svg' ? svgSize(bytes) : { width: image.get_width(), height: image.get_height() }
    if (format !== 'svg') {
      level = levelFor(source, fit(source), false)
      for (let step = 0; step < level; step++) await onWorker(image, 'shrink_x2')
    }
    return [level, { texture: ImageTexture.create_from_image(image), source, bytes: Number(image.get_data_size()), users: 0 }]
  }

  const load = async (url: string, fit: (source: Size) => Size | null): Promise<LoadedImage> => {
    for (;;) {
      const known = cached(url, fit)
      if (known) return use(url, known)
      const other = running.get(url)
      if (!other) break
      // The same picture twice: the second one waits, then looks again. An error is its own to find.
      await other.catch(() => undefined)
    }
    const work = (async () => {
      if (active >= concurrency) await new Promise<void>((next) => queue.push(next))
      else active++
      try {
        const [level, entry] = await decode(url, fit)
        const levels = cache.get(url) ?? new Map<number, Entry>()
        cache.set(url, levels.set(level, entry))
        total += entry.bytes
        const picture = use(url, entry)
        trim(maxBytes)
        return picture
      } finally {
        running.delete(url)
        const next = queue.shift()
        if (next) next()
        else active--
      }
    })()
    running.set(url, work)
    return work
  }
  return Object.defineProperty(Object.assign(load, { clear: () => trim(0) }), 'bytes', { get: () => total }) as ReturnType<typeof createImageLoader>
}

interface FetchAnswer {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  arrayBuffer(): Promise<ArrayBuffer>
}
