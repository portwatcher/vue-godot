import { fetch as godotFetch, resolveObjectURL } from '@vue-godot/browser'
import {
  FileAccess,
  Image,
  ImageTexture,
  ResourceLoader,
  type Texture2D,
} from 'godot'
import { resolveAssetPath } from './assetResolver.js'
import { parseDataUri } from './dataUri.js'
import {
  loadThroughRemoteTextureCache,
  type DecodedRemoteTexture,
} from './remoteTextureCache.js'

/**
 * Union of all `Image.load_*_from_buffer` method names.
 * Used to index into an `Image` instance in a type-safe way.
 */
type ImageBufferLoaderMethod =
  | 'load_png_from_buffer'
  | 'load_jpg_from_buffer'
  | 'load_webp_from_buffer'
  | 'load_bmp_from_buffer'
  | 'load_tga_from_buffer'
  | 'load_svg_from_buffer'
  | 'load_ktx_from_buffer'

/**
 * Call the appropriate `Image.load_*_from_buffer` method in a type-safe
 * manner without unsafe casts.
 */
function callImageLoader(
  image: Image,
  method: ImageBufferLoaderMethod,
  buffer: ArrayBuffer,
): number {
  switch (method) {
    case 'load_png_from_buffer':
      return image.load_png_from_buffer(buffer)
    case 'load_jpg_from_buffer':
      return image.load_jpg_from_buffer(buffer)
    case 'load_webp_from_buffer':
      return image.load_webp_from_buffer(buffer)
    case 'load_bmp_from_buffer':
      return image.load_bmp_from_buffer(buffer)
    case 'load_tga_from_buffer':
      return image.load_tga_from_buffer(buffer)
    case 'load_svg_from_buffer':
      return image.load_svg_from_buffer(buffer)
    case 'load_ktx_from_buffer':
      return image.load_ktx_from_buffer(buffer)
  }
}

/**
 * MIME-type to Image buffer-loader method name mapping.
 */
const mimeToLoader: Record<string, ImageBufferLoaderMethod> = {
  'image/png': 'load_png_from_buffer',
  'image/jpeg': 'load_jpg_from_buffer',
  'image/jpg': 'load_jpg_from_buffer',
  'image/webp': 'load_webp_from_buffer',
  'image/bmp': 'load_bmp_from_buffer',
  'image/x-tga': 'load_tga_from_buffer',
  'image/tga': 'load_tga_from_buffer',
  'image/svg+xml': 'load_svg_from_buffer',
  'image/ktx': 'load_ktx_from_buffer',
}

/**
 * File-extension to Image buffer-loader method name mapping.
 * Used when MIME type is unavailable (e.g. remote URLs).
 */
const extToLoader: Record<string, ImageBufferLoaderMethod> = {
  '.png': 'load_png_from_buffer',
  '.jpg': 'load_jpg_from_buffer',
  '.jpeg': 'load_jpg_from_buffer',
  '.webp': 'load_webp_from_buffer',
  '.bmp': 'load_bmp_from_buffer',
  '.tga': 'load_tga_from_buffer',
  '.svg': 'load_svg_from_buffer',
  '.ktx': 'load_ktx_from_buffer',
}

/**
 * Magic-byte signatures for common image formats.
 * Checked in order; first match wins.
 */
const magicSignatures: Array<{
  bytes: number[]
  offset: number
  loader: ImageBufferLoaderMethod
}> = [
  {
    bytes: [0x89, 0x50, 0x4e, 0x47],
    offset: 0,
    loader: 'load_png_from_buffer',
  }, // PNG
  { bytes: [0xff, 0xd8, 0xff], offset: 0, loader: 'load_jpg_from_buffer' }, // JPEG
  {
    bytes: [0x52, 0x49, 0x46, 0x46],
    offset: 0,
    loader: 'load_webp_from_buffer',
  }, // RIFF (WebP)
  { bytes: [0x42, 0x4d], offset: 0, loader: 'load_bmp_from_buffer' }, // BMP
]

// ---------------------------------------------------------------------------
// Source-type detection (re-exported from assetResolver for backward compat)
// ---------------------------------------------------------------------------

export { classifySource } from './assetResolver.js'
export type { SourceKind } from './assetResolver.js'

import { classifySource } from './assetResolver.js'

// ---------------------------------------------------------------------------
// Buffer → ImageTexture
// ---------------------------------------------------------------------------

function loaderForMime(mime: string): ImageBufferLoaderMethod | null {
  return mimeToLoader[mime.toLowerCase()] ?? null
}

function loaderForExtension(url: string): ImageBufferLoaderMethod | null {
  const cleaned = url.split('?')[0].split('#')[0]
  const dot = cleaned.lastIndexOf('.')
  if (dot === -1) return null
  const ext = cleaned.slice(dot).toLowerCase()
  return extToLoader[ext] ?? null
}

function loaderFromMagicBytes(
  buffer: ArrayBuffer,
): ImageBufferLoaderMethod | null {
  const view = new Uint8Array(buffer)
  for (const sig of magicSignatures) {
    if (view.length < sig.offset + sig.bytes.length) continue
    let match = true
    for (let i = 0; i < sig.bytes.length; i++) {
      if (view[sig.offset + i] !== sig.bytes[i]) {
        match = false
        break
      }
    }
    if (match) return sig.loader
  }
  return null
}

/**
 * Create an ImageTexture from a raw buffer.
 *
 * Resolves the correct `Image.load_*_from_buffer` method using
 * (in priority order): explicit MIME type → magic bytes.
 */
export function createTextureFromBuffer(
  buffer: ArrayBuffer,
  mime?: string,
): ImageTexture | null {
  const loader =
    (mime ? loaderForMime(mime) : null) ?? loaderFromMagicBytes(buffer)
  if (!loader) return null

  const image = new Image()
  const err = callImageLoader(image, loader, buffer)
  // GError 0 === OK
  if (err !== 0) return null

  return ImageTexture.create_from_image(image)
}

export function loadSvgTextureFromFile(
  path: string,
  scale = 1,
): ImageTexture | null {
  try {
    const bytes = FileAccess.get_file_as_bytes(path)
    const buffer = bytes.to_array_buffer()
    if (buffer.byteLength === 0) {
      return null
    }

    const image = new Image()
    const err = image.load_svg_from_buffer(buffer, scale)
    if (err !== 0) return null

    return ImageTexture.create_from_image(image)
  } catch (error) {
    console.warn(
      `[vue-godot] Unable to load SVG texture from ${path}:`,
      error,
    )
    return null
  }
}

// ---------------------------------------------------------------------------
// Remote fetching
// ---------------------------------------------------------------------------

/** Options for loading a remote (`http://` / `https://`) image. */
export interface RemoteTextureOptions {
  /**
   * Key for the in-memory texture cache and for sharing a request in flight,
   * instead of the URL as given. Use it for signed URLs whose query changes
   * while the image stays the same. An empty string means the URL.
   */
  cacheKey?: string
  /** Downscale decoded image proportionally so its width does not exceed this (pixels). */
  maxWidth?: number
  /** Downscale decoded image proportionally so its height does not exceed this (pixels). */
  maxHeight?: number
  /** Generate mipmaps on the decoded image before uploading to the GPU. */
  mipmaps?: boolean
}

export const DEFAULT_MAX_CONCURRENT_REMOTE_LOADS = 6

let maxConcurrentRemoteLoads = DEFAULT_MAX_CONCURRENT_REMOTE_LOADS
let activeRemoteLoads = 0
const remoteLoadWaiters: Array<() => void> = []

/** Limit simultaneous remote image fetches and decodes (default 6). */
export const configureRemoteTextureConcurrency = function (max: number): void {
  if (!Number.isInteger(max) || max < 1) {
    throw new RangeError(
      `[vue-godot/html] remote texture concurrency must be a positive integer, got ${max}`,
    )
  }
  maxConcurrentRemoteLoads = max
  drainRemoteLoadQueue()
}

const drainRemoteLoadQueue = function (): void {
  while (
    activeRemoteLoads < maxConcurrentRemoteLoads &&
    remoteLoadWaiters.length > 0
  ) {
    const next = remoteLoadWaiters.shift()
    if (next) {
      activeRemoteLoads += 1
      next()
    }
  }
}

const withRemoteLoadSlot = async function <T>(
  task: () => Promise<T>,
): Promise<T> {
  if (activeRemoteLoads < maxConcurrentRemoteLoads) {
    activeRemoteLoads += 1
  } else {
    await new Promise<void>((resolve) => {
      remoteLoadWaiters.push(resolve)
    })
  }
  try {
    return await task()
  } finally {
    activeRemoteLoads -= 1
    drainRemoteLoadQueue()
  }
}

/** Aspect-preserving target dimensions bounded by maxWidth/maxHeight, never upscaling. */
export const computeBoundedDimensions = function (
  width: number,
  height: number,
  maxWidth?: number,
  maxHeight?: number,
): { width: number; height: number } | null {
  if (width <= 0 || height <= 0) {
    return null
  }
  const boundW =
    typeof maxWidth === 'number' && Number.isFinite(maxWidth) && maxWidth > 0
      ? Math.floor(maxWidth)
      : Infinity
  const boundH =
    typeof maxHeight === 'number' && Number.isFinite(maxHeight) && maxHeight > 0
      ? Math.floor(maxHeight)
      : Infinity
  if (width <= boundW && height <= boundH) {
    return null
  }
  const scale = Math.min(boundW / width, boundH / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

const resolveRemoteCacheKey = function (
  url: string,
  options: RemoteTextureOptions,
): string {
  if (options.cacheKey) {
    return options.cacheKey
  }
  const hasTransform =
    (options.maxWidth != null && options.maxWidth > 0) ||
    (options.maxHeight != null && options.maxHeight > 0) ||
    options.mipmaps === true
  if (!hasTransform) {
    return url
  }
  const w = options.maxWidth ? Math.floor(options.maxWidth) : 0
  const h = options.maxHeight ? Math.floor(options.maxHeight) : 0
  const m = options.mipmaps ? 1 : 0
  return `${url}\0w=${w},h=${h},m=${m}`
}

/**
 * Fetch a remote image and return it as an ImageTexture.
 *
 * Uses `@vue-godot/browser`'s fetch implementation which is built on
 * Godot's HTTPClient — no browser APIs required.
 *
 * Loads go through the in-memory remote texture cache: overlapping loads of
 * one key share one request, and a decoded texture is reused until it is
 * evicted or cleared (see `configureRemoteTextureCache`). The key is the URL
 * as given, or `options.cacheKey`.
 *
 * Returns `null` if the request fails or the format is unsupported; such
 * results are not cached.
 */
export function fetchRemoteTexture(
  url: string,
  options: RemoteTextureOptions = {},
): Promise<ImageTexture | null> {
  return loadThroughRemoteTextureCache(resolveRemoteCacheKey(url, options), () =>
    withRemoteLoadSlot(() => downloadRemoteTexture(url, options)),
  )
}

async function downloadRemoteTexture(
  url: string,
  options: RemoteTextureOptions,
): Promise<DecodedRemoteTexture | null> {
  const res = await godotFetch(url)
  if (!res.ok) {
    return null
  }

  const contentType = res.headers.get('content-type') ?? undefined
  const buffer = await res.arrayBuffer()

  // Determine format: content-type header → file extension → magic bytes
  const mime =
    contentType && contentType !== 'application/octet-stream'
      ? contentType.split(';')[0].trim()
      : undefined

  const loaderMethod =
    (mime ? loaderForMime(mime) : null) ??
    loaderForExtension(url) ??
    loaderFromMagicBytes(buffer)

  if (!loaderMethod) {
    return null
  }

  const image = new Image()
  const err = callImageLoader(image, loaderMethod, buffer)
  if (err !== 0) {
    return null
  }

  const target = computeBoundedDimensions(
    Number(image.get_width()),
    Number(image.get_height()),
    options.maxWidth,
    options.maxHeight,
  )
  if (target) {
    image.resize(
      target.width,
      target.height,
      Image.Interpolation.INTERPOLATE_BILINEAR,
    )
  }
  if (options.mipmaps === true) {
    image.generate_mipmaps()
  }

  return {
    texture: ImageTexture.create_from_image(image),
    bytes: Number(image.get_data_size()),
  }
}

// ---------------------------------------------------------------------------
// Unified loader
// ---------------------------------------------------------------------------

/**
 * Load a texture from any supported source string.
 *
 * Supported source types:
 *   - Godot resource paths (`res://`, `user://`, relative)
 *   - Data URIs (`data:image/png;base64,…`)
 *   - Remote URLs (`http://`, `https://`), through the remote texture cache
 *     (`options.cacheKey` replaces the URL as the cache key)
 *
 * Returns a Promise that resolves to the texture or `null`.
 */
export async function loadTexture(
  src: string,
  options: RemoteTextureOptions = {},
): Promise<Texture2D | ImageTexture | null> {
  const kind = classifySource(src)

  if (kind === 'local') {
    const path = resolveAssetPath(src)
    const loaded = ResourceLoader.load(path) as Texture2D | null
    if (loaded) {
      return loaded
    }
    if (path.toLowerCase().endsWith('.svg')) {
      return loadSvgTextureFromFile(path)
    }
    return null
  }

  if (kind === 'data-uri') {
    const parsed = parseDataUri(src)
    if (!parsed) return null
    return createTextureFromBuffer(parsed.buffer, parsed.mime)
  }

  if (kind === 'blob') {
    const blob = resolveObjectURL(src)
    if (!blob) return null
    const buffer = await blob.arrayBuffer()
    return createTextureFromBuffer(buffer, blob.type || undefined)
  }

  if (kind === 'remote') {
    return fetchRemoteTexture(src, options)
  }

  return null
}

/**
 * Create an ImageTexture from binary data (ArrayBuffer / Uint8Array).
 *
 * The format is auto-detected from magic bytes, or you can pass
 * an explicit MIME type.
 *
 * Usage:
 *   const tex = loadTextureFromBinary(pngArrayBuffer)
 *   const tex = loadTextureFromBinary(jpgUint8Array, 'image/jpeg')
 */
export function loadTextureFromBinary(
  data: ArrayBuffer | Uint8Array,
  mime?: string,
): ImageTexture | null {
  const buffer =
    data instanceof Uint8Array
      ? (data.buffer.slice(
          data.byteOffset,
          data.byteOffset + data.byteLength,
        ) as ArrayBuffer)
      : data
  return createTextureFromBuffer(buffer, mime)
}
