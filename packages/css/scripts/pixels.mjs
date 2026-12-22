// Compares two pictures of one page and says which elements look different.
import fs from 'node:fs'
import zlib from 'node:zlib'

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }

/** Decodes an 8-bit PNG without interlacing to RGB. */
export function readPng(file) {
  const data = fs.readFileSync(file)
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  const channels = CHANNELS[data[25]]
  if (data[24] !== 8 || !channels || data[28] !== 0) throw new Error(`${file}: unsupported PNG format`)
  const parts = []
  for (let at = 8; at < data.length; at += 12 + data.readUInt32BE(at)) {
    if (data.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(data.subarray(at + 8, at + 8 + data.readUInt32BE(at)))
  }
  const raw = zlib.inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const lines = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= channels ? lines[at - channels] : 0
      const up = y ? lines[at - stride] : 0
      const corner = y && x >= channels ? lines[at - stride - channels] : 0
      let guess = 0
      if (filter === 1) guess = left
      else if (filter === 2) guess = up
      else if (filter === 3) guess = (left + up) >> 1
      else if (filter === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
        guess = a <= b && a <= c ? left : b <= c ? up : corner
      }
      lines[at] = raw[y * (stride + 1) + 1 + x] + guess
    }
  }
  const rgb = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = lines[i * channels + (channels > 2 ? c : 0)]
  }
  return { width, height, rgb }
}

/** The colour of a pixel is nowhere in the 3x3 pixels around the same place of the other picture. */
function isMissing(from, to, x, y, tolerance) {
  const at = (y * from.width + x) * 3
  for (let ny = Math.max(0, y - 1); ny <= Math.min(to.height - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(to.width - 1, x + 1); nx++) {
      const other = (ny * to.width + nx) * 3
      let worst = 0
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(from.rgb[at + c] - to.rgb[other + c]))
      if (worst <= tolerance) return false
    }
  }
  return true
}

/**
 * A pixel counts as different when its colour is missing in the other picture, in either direction.
 * One pixel of tolerance keeps the smoothing of text out of the numbers.
 * Each pixel belongs to the last node in document order that covers it.
 */
export function comparePictures(chromeFile, engineFile, nodes, { ratio = 1, tolerance = 40 } = {}) {
  const [a, b] = [readPng(chromeFile), readPng(engineFile)]
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`pictures have different sizes: ${a.width}x${a.height} and ${b.width}x${b.height}`)
  }
  const owner = new Uint32Array(a.width * a.height)
  for (const node of nodes) {
    if (!node.seen || node.shape) continue
    const [x, y, w, h] = node.rect.map((v) => v * ratio)
    const right = Math.min(a.width, Math.round(x + w))
    const bottom = Math.min(a.height, Math.round(y + h))
    for (let row = Math.max(0, Math.round(y)); row < bottom; row++) {
      const from = Math.max(0, Math.round(x))
      if (from < right) owner.fill(node.id, row * a.width + from, row * a.width + right)
    }
  }
  const regions = new Map()
  let different = 0
  let sum = 0
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const at = y * a.width + x
      for (let c = 0; c < 3; c++) sum += Math.abs(a.rgb[at * 3 + c] - b.rgb[at * 3 + c])
      const region = regions.get(owner[at]) ?? { id: owner[at], pixels: 0, different: 0 }
      region.pixels++
      if (isMissing(a, b, x, y, tolerance) || isMissing(b, a, x, y, tolerance)) {
        region.different++
        different++
      }
      regions.set(owner[at], region)
    }
  }
  return {
    pixels: owner.length,
    different,
    /** Mean difference of a channel, 0 to 255. */
    mean: sum / owner.length / 3,
    regions: [...regions.values()].filter((r) => r.different).sort((p, q) => q.different - p.different),
  }
}
