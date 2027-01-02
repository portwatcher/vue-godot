import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vgcss-pages-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
const tool = path.join(folder, 'file-pages')
const source = new URL('./file-pages.cpp', import.meta.url).pathname
const built = process.platform !== 'win32' && spawnSync('c++', ['-std=c++17', '-Wall', '-Werror', '-o', tool, source], { stdio: 'inherit' }).status === 0

test('memory gets the pages of a file, and the file keeps its content', { skip: built ? false : 'no C++ compiler' }, () => {
  for (const size of [70_001, 65_536]) {
    const file = path.join(folder, `${size}`)
    fs.writeFileSync(file, Buffer.from(Array.from({ length: size }, (_, index) => (index * 31 + (index >> 8)) & 255)))
    const { stdout, status } = spawnSync(tool, [file], { encoding: 'utf8' })
    assert.equal(status, 0)
    assert.equal(stdout, 'shifted 0 done 1 same 1 after 7 file 1\n', `${size} bytes`)
  }
})

/** A font with two tables; the list of tables gives the place of each. */
const font = (bodies) => {
  const list = 12 + 16 * bodies.length
  const out = Buffer.alloc(list + bodies.reduce((sum, body) => sum + body.length, 0))
  out.writeUInt32BE(0x00010000, 0)
  out.writeUInt16BE(bodies.length, 4)
  let place = list
  bodies.forEach((body, index) => {
    out.write(`tab${index}`, 12 + 16 * index, 'latin1')
    out.writeUInt32BE(place, 12 + 16 * index + 8)
    out.writeUInt32BE(body.length, 12 + 16 * index + 12)
    body.copy(out, place)
    place += body.length
  })
  return out
}
const tables = (file) =>
  Array.from({ length: file.readUInt16BE(4) }, (_, index) => {
    const place = file.readUInt32BE(12 + 16 * index + 8)
    return file.subarray(place, place + file.readUInt32BE(12 + 16 * index + 12))
  })

/** A zip file. `compressed` entries have the method of deflate. */
const zip = (entries, comment = '') => {
  const parts = []
  const list = []
  let offset = 0
  for (const { name, data, compressed = false, extra = 0 } of entries) {
    const head = Buffer.alloc(30 + name.length + extra)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(name.length, 26)
    head.writeUInt16LE(extra, 28)
    head.write(name, 30)
    const entry = Buffer.alloc(46 + name.length)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(compressed ? 8 : 0, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    entry.write(name, 46)
    parts.push(head, data)
    list.push(entry)
    offset += head.length + data.length
  }
  const end = Buffer.alloc(22 + comment.length)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt32LE(Buffer.concat(list).length, 12)
  end.writeUInt32LE(offset, 16)
  end.write(comment, 22)
  return Buffer.concat([...parts, ...list, end])
}

test('a font in a package gets its pages from there, wherever it begins', { skip: built ? false : 'no C++ compiler' }, () => {
  const bodies = [40_001, 9_000].map((size) => Buffer.from(Array.from({ length: size }, (_, index) => (index * 7 + (index >> 8)) & 255)))
  const data = font(bodies)
  const packed = path.join(folder, 'app.apk')
  const copy = path.join(folder, 'copy.ttf')
  const run = (name) => spawnSync(tool, [packed, name, copy], { encoding: 'utf8' }).stdout
  for (const extra of [0, 1, 3, 4_030, 4_090]) {
    fs.writeFileSync(
      packed,
      zip(
        [
          { name: 'assets/other.ttf', data: Buffer.alloc(13) },
          { name: 'assets/font.ttf', data, extra },
          { name: 'assets/small.ttf', data, compressed: true },
        ],
        extra === 1 ? 'a comment' : '',
      ),
    )
    assert.match(run('assets/font.ttf'), /^offset \d+ done 1 at \d+ start 44$/m, `${extra} more bytes`)
    assert.deepEqual(tables(fs.readFileSync(copy)), bodies)
    assert.equal(run('assets/small.ttf'), 'no file without compression\n')
    assert.equal(run('assets/font'), 'no file without compression\n')
  }
  fs.writeFileSync(packed, 'not a package')
  assert.equal(run('assets/font.ttf'), 'no file without compression\n')
})
