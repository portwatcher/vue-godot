import { Callable, DirAccess, FileAccess, Image, ImageTexture, PackedByteArray, ResourceLoader, Texture2D, WorkerThreadPool } from 'godot'
import { digestSync, GodotTextEncoder } from '@vue-godot/browser'
import { nextFrame, perFrame } from '../env.js'
import { download, hasBytes, localPath, readFile } from './files.js'
import type { LoadedImage, Platform, Size } from '../platform.js'

export interface ImageLoaderOptions {
  /** Maps the address of a picture, for example `/logo.png` to `res://assets/logo.png`. */
  resolve?(url: string): string
  /**
   * What stays the same when a picture gets another address, for example the address without its signature. The caches use it as
   * the name of the picture. Default: the address.
   */
  identify?(url: string): string
  /** Decoded pictures that nobody shows are kept up to this limit. Default 64 MiB. */
  maxBytes?: number
  /** Downloads and decodes that run at the same time. Default 6. */
  concurrency?: number
  /** Files kept for the next start, as long as `Cache-Control` allows. 0 keeps none. Default 128 MiB. */
  diskBytes?: number
  /** Seconds that a file is kept when `Cache-Control` has no `max-age`. Default 0: it is not kept. */
  defaultMaxAge?: number
  /** Default `user://image-cache`. */
  directory?: string
}

interface Entry {
  texture: Texture2D
  source: Size
  /** `svg` can be larger than its source. `resource` is an imported picture of Godot, which has one size. */
  kind: 'pixels' | 'svg' | 'resource'
  color?: readonly [number, number, number]
  bytes: number
  users: number
}

/** A file of the app up to this size is an icon. It is decoded at once, so all icons of a bar show in the same frame. */
const ICON_BYTES = 32 << 10

/** Bytes of new textures in one frame: one picture of 512 x 512 pixels with alpha. */
const UPLOAD_BYTES = 1 << 20

/** The files of the disk cache: hash of the address, end of the life, size. */
const CACHED = /^[\da-f]{64}-(\d+)-(\d+)$/

type Format = 'png' | 'jpg' | 'webp' | 'bmp' | 'svg'

function formatOf(bytes: Uint8Array): Format | null {
  const is = (at: number, ...values: number[]): boolean => hasBytes(bytes, at, ...values)
  if (is(0, 0x89, 0x50, 0x4e, 0x47)) return 'png'
  if (is(0, 0xff, 0xd8, 0xff)) return 'jpg'
  if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'
  if (is(0, 0x42, 0x4d)) return 'bmp'
  return /<svg[\s>]/.test(ascii(bytes, 1024)) ? 'svg' : null
}
function ascii(bytes: Uint8Array, count: number): string {
  return String.fromCharCode(...bytes.subarray(0, count))
}

/** Looks at 8 x 8 pixels all over the picture, and takes the average of the largest group of similar ones. Clear ones do not count. */
function mainColorOf(image: Image): readonly [number, number, number] | undefined {
  const groups = new Map<number, number[][]>()
  const at = (step: number, size: number): number => Math.floor(((step + 0.5) * size) / 8)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const { r, g, b, a } = image.get_pixel(at(x, image.get_width()), at(y, image.get_height()))
      if (a < 0.5) continue
      const color = [r, g, b].map((part) => Math.round(part * 255))
      const key = color.reduce((sum, part) => sum * 8 + (part >> 5), 0)
      groups.set(key, [...(groups.get(key) ?? []), color])
    }
  }
  const [first, ...others] = groups.values()
  if (!first) return undefined
  const most = others.reduce((best, group) => (group.length > best.length ? group : best), first)
  const mean = (index: number): number => Math.round(most.reduce((sum, color) => sum + color[index], 0) / most.length)
  return [mean(0), mean(1), mean(2)]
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

const atOnce = async (image: Image, method: string, ...values: unknown[]): Promise<void> => void image.callv(method, values)

/** Calls a method of `image` on a worker thread, so a large picture does not stop the frame. */
async function onWorker(image: Image, method: string, ...values: unknown[]): Promise<void> {
  // By name: another thread cannot call a JavaScript function.
  const task = Number(WorkerThreadPool.add_task(new Callable(image, method).bindv(values)))
  while (!WorkerThreadPool.is_task_completed(task)) await new Promise<void>((done) => nextFrame(done))
  WorkerThreadPool.wait_for_task_completion(task)
}

/**
 * Clear pixels are black in most files. Godot mixes them with the color beside them when it makes a picture smaller, which
 * draws a dark line around an icon. So they get that color first.
 */
async function spreadColors(image: Image, run: typeof atOnce): Promise<void> {
  if (image.get_format() === Image.Format.FORMAT_RGBA8) await run(image, 'fix_alpha_edges')
}

/** Files under a hash of the address. The name also has the end of the life and the size. */
class DiskCache {
  private files: Map<string, { name: string; expires: number; size: number }> | null = null
  private total = 0
  constructor(
    private readonly directory: string,
    private readonly limit: number,
    private readonly defaultMaxAge: number,
  ) {}

  private list(): Map<string, { name: string; expires: number; size: number }> {
    if (this.files) return this.files
    this.files = new Map()
    if (!DirAccess.dir_exists_absolute(this.directory)) DirAccess.make_dir_recursive_absolute(this.directory)
    const names = DirAccess.get_files_at(this.directory)
    for (let index = 0; index < names.size(); index++) {
      const name = String(names.get(index))
      const [, expires, size] = CACHED.exec(name) ?? []
      // The app can have other files in this folder.
      if (!expires) continue
      if (Number(expires) > Date.now()) {
        this.files.set(name.slice(0, 64), { name, expires: Number(expires), size: Number(size) })
        this.total += Number(size)
      } else DirAccess.remove_absolute(`${this.directory}/${name}`)
    }
    return this.files
  }
  private drop(key: string): void {
    const file = this.list().get(key)
    if (!file) return
    this.list().delete(key)
    this.total -= file.size
    DirAccess.remove_absolute(`${this.directory}/${file.name}`)
  }
  has(name: string): boolean {
    return this.limit > 0 && (this.list().get(hash(name))?.expires ?? 0) > Date.now()
  }
  read(name: string): Uint8Array | null {
    if (!this.limit) return null
    const key = hash(name)
    const file = this.list().get(key)
    if (!file) return null
    const bytes = file.expires > Date.now() ? readFile(`${this.directory}/${file.name}`) : null
    if (bytes?.length === file.size) return bytes
    this.drop(key)
    return null
  }
  write(name: string, bytes: Uint8Array, control: string): void {
    const age = /no-store|no-cache/i.test(control) ? 0 : Number(/max-age=(\d+)/i.exec(control)?.[1] ?? this.defaultMaxAge)
    if (!this.limit || !age || bytes.length > this.limit / 4) return
    const key = hash(name)
    this.drop(key)
    const files = this.list()
    if (this.total + bytes.length > this.limit) {
      // Each picture of a list is written while the list moves, and a full cache has thousands of files. So this makes room for many.
      for (const [old] of [...files].sort(([, a], [, b]) => a.expires - b.expires)) {
        if (this.total + bytes.length <= this.limit * 0.9) break
        this.drop(old)
      }
    }
    const expires = Date.now() + age * 1000
    const fileName = `${key}-${expires}-${bytes.length}`
    const file = FileAccess.open(`${this.directory}/${fileName}`, FileAccess.ModeFlags.WRITE)
    if (!file) return
    file.store_buffer(PackedByteArray.fromTypedArray(bytes))
    file.close()
    files.set(key, { name: fileName, expires, size: bytes.length })
    this.total += bytes.length
  }
}

/** The name can be an address with a signature, so its hash names the file. */
function hash(text: string): string {
  const digest = new Uint8Array(digestSync('SHA-256', new GodotTextEncoder().encode(text)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * `platform.loadImage` for Godot: downloads with `fetch`, decodes on a worker thread, halves the
 * picture until it is just larger than its place on the screen, and keeps the result.
 */
export function createImageLoader(options: ImageLoaderOptions = {}): NonNullable<Platform['loadImage']> & { clear(): void; readonly bytes: number } {
  const { maxBytes = 64 << 20, concurrency = 6, diskBytes = 128 << 20, defaultMaxAge = 0, directory = 'user://image-cache' } = options
  const { resolve = (url: string) => url, identify = (url: string) => url } = options
  const disk = new DiskCache(directory, diskBytes, defaultMaxAge)
  /** Name of the picture, then level. The order of the names is the order of their use. */
  const cache = new Map<string, Map<number, Entry>>()
  const running = new Map<string, Promise<unknown>>()
  const queue: (() => void)[] = []
  const upload = perFrame(UPLOAD_BYTES)
  let [active, total] = [0, 0]

  const trim = (limit: number): void => {
    for (const [name, levels] of cache) {
      for (const [level, entry] of levels) {
        if (total <= limit) return
        if (entry.users) continue
        levels.delete(level)
        total -= entry.bytes
      }
      if (!levels.size) cache.delete(name)
    }
  }
  const use = (name: string, entry: Entry): LoadedImage => {
    const levels = cache.get(name)
    if (levels) {
      cache.delete(name)
      cache.set(name, levels)
    }
    entry.users++
    let held = true
    return {
      texture: entry.texture,
      width: entry.source.width,
      height: entry.source.height,
      color: entry.color,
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
  /** The smallest one that is large enough. `exact` when no smaller one would do. */
  const cached = (name: string, fit: (source: Size) => Size | null): { entry: Entry; exact: boolean } | null => {
    const levels = cache.get(name)
    if (!levels) return null
    const [{ source, kind }] = levels.values()
    const wanted = levelFor(source, fit(source), kind === 'svg')
    const level = Math.max(...[...levels.keys()].filter((entry) => entry <= wanted))
    const entry = levels.get(level)
    return entry ? { entry, exact: level === wanted || kind === 'resource' } : null
  }
  /** Whether the file can be read again without the network. */
  const isNear = (url: string): boolean => {
    const path = localPath(resolve(url))
    return !/^https?:/i.test(path) || disk.has(identify(path))
  }

  const fetchPicture = async (url: string): Promise<Uint8Array> => {
    const name = identify(url)
    const known = disk.read(name)
    if (known) return known
    const { bytes, control } = await download(url)
    if (/^https?:/i.test(url)) disk.write(name, bytes, control)
    return bytes
  }
  const decode = async (url: string, fit: (source: Size) => Size | null): Promise<[number, Entry]> => {
    const path = localPath(resolve(url))
    if (path.startsWith('res://') && ResourceLoader.exists(path)) {
      const texture = ResourceLoader.load(path)
      if (!(texture instanceof Texture2D)) throw new Error('The resource is not a picture')
      // Godot has it in its own cache and in its own format.
      return [0, { texture, source: { width: texture.get_width(), height: texture.get_height() }, kind: 'resource', bytes: 0, users: 0 }]
    }
    const bytes = /^(res|user):/.test(path) ? readFile(path) : await fetchPicture(path)
    const format = bytes && formatOf(bytes)
    if (!format) throw new Error('The picture has no known format')
    const image = new Image()
    const icon = path.startsWith('res:') && bytes.length <= ICON_BYTES
    const run = icon ? atOnce : onWorker
    const data = PackedByteArray.fromTypedArray(bytes)
    let source: Size
    let level = 0
    if (format === 'svg') {
      source = svgSize(bytes)
      level = levelFor(source, fit(source), true)
      await run(image, 'load_svg_from_buffer', data, 2 ** -level)
    } else await run(image, `load_${format}_from_buffer`, data)
    if (image.is_empty()) throw new Error('The picture is broken')
    source = format === 'svg' ? svgSize(bytes) : { width: image.get_width(), height: image.get_height() }
    if (format !== 'svg') {
      level = levelFor(source, fit(source), false)
      for (let step = 0; step < level; step++) {
        await spreadColors(image, run)
        await run(image, 'shrink_x2')
      }
    }
    await spreadColors(image, run)
    const size = Number(image.get_data_size())
    if (!icon) await upload(size)
    const color = icon ? undefined : mainColorOf(image)
    return [level, { texture: ImageTexture.create_from_image(image), source, kind: format === 'svg' ? 'svg' : 'pixels', color, bytes: size, users: 0 }]
  }

  const load = async (url: string, fit: (source: Size) => Size | null): Promise<LoadedImage> => {
    const name = identify(url)
    let known: ReturnType<typeof cached>
    for (;;) {
      known = cached(name, fit)
      // A picture that is drawn much smaller than it is has jagged edges.
      if (known && (known.exact || !isNear(url))) return use(name, known.entry)
      const other = running.get(name)
      if (!other) break
      // The same picture twice: the second one waits, then looks again. An error is its own to find.
      await other.catch(() => undefined)
    }
    const work = (async () => {
      // What is in the app does not wait behind downloads.
      const local = localPath(resolve(url)).startsWith('res:')
      if (local) active++
      else if (active >= concurrency) await new Promise<void>((next) => queue.push(next))
      else active++
      try {
        const [level, entry] = await decode(url, fit)
        const levels = cache.get(name) ?? new Map<number, Entry>()
        cache.set(name, levels.set(level, entry))
        total += entry.bytes
        const picture = use(name, entry)
        trim(maxBytes)
        return picture
      } catch (error) {
        // A `blob:` address can be gone, but its picture is here.
        if (known) return use(name, known.entry)
        throw error
      } finally {
        running.delete(name)
        active--
        if (active < concurrency) {
          const next = queue.shift()
          if (next) {
            active++
            next()
          }
        }
      }
    })()
    running.set(name, work)
    return work
  }
  return Object.defineProperty(Object.assign(load, { clear: () => trim(0) }), 'bytes', { get: () => total }) as ReturnType<typeof createImageLoader>
}
