import * as fs from 'node:fs'
import * as path from 'node:path'

const MIME_TYPES: Record<string, string> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  flac: 'audio/flac',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  otf: 'font/otf',
  pdf: 'application/pdf',
  png: 'image/png',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  txt: 'text/plain',
  wasm: 'application/wasm',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

/** An imported file as a `data:` address. Vite does the same with every asset when it builds a library, as an app here is. */
export function assetDataUrl(file: string): string {
  const type = MIME_TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream'
  return `data:${type};base64,${fs.readFileSync(file).toString('base64')}`
}
