import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { comparePictures } from '../scripts/pixels.mjs'

/** A grey PNG with one byte for each pixel. The reader does not look at the checksums. */
function writePng(file, width, pixels) {
  const height = pixels.length / width
  const chunk = (type, data) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, data, Buffer.alloc(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const rows = Array.from({ length: height }, (_, y) => Buffer.from([0, ...pixels.slice(y * width, (y + 1) * width)]))
  fs.writeFileSync(file, Buffer.concat([Buffer.alloc(8), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]))
}

test('a missing shape counts for the last node that covers it, a shift of one pixel does not count', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vgcss-'))
  t.after(() => fs.rmSync(folder, { recursive: true }))
  const [a, b, c] = ['a', 'b', 'c'].map((name) => path.join(folder, `${name}.png`))
  const dot = (at) => Array.from({ length: 64 }, (_, i) => (i === at ? 0 : 255))
  writePng(a, 8, dot(18))
  writePng(b, 8, dot(-1))
  writePng(c, 8, dot(19))
  const node = (id, rect, seen = true) => ({ id, rect, seen, shape: false })
  const nodes = [node(1, [0, 0, 8, 8]), node(2, [1, 1, 4, 4]), node(3, [0, 0, 8, 8], false)]
  const missing = comparePictures(a, b, nodes)
  assert.equal(missing.different, 1)
  assert.deepEqual(missing.regions, [{ id: 2, pixels: 16, different: 1 }])
  assert.equal(comparePictures(a, c, nodes).different, 0)
})
