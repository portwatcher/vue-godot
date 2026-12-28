import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const isMac = process.platform === 'darwin'
const options = { skip: isMac ? false : 'the types of files are a part of macOS' }
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vuegodot-accept-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
const file = (name) => fileURLToPath(new URL(name, import.meta.url))
const program = path.join(folder, 'accept-filter')
if (isMac) {
  const frameworks = ['Foundation', 'UniformTypeIdentifiers'].flatMap((name) => ['-framework', name])
  const sources = [file('accept-filter.mm'), file('../native/src/accept_filter.mm')]
  const built = spawnSync('c++', ['-std=c++17', '-fobjc-arc', '-Wall', '-Werror', ...sources, ...frameworks, '-o', program], { encoding: 'utf8' })
  assert.equal(built.status, 0, built.stderr)
}
const ask = (accept, ...files) => JSON.parse(spawnSync(program, [accept, ...files.flat()], { encoding: 'utf8' }).stdout)

test('pictures use the photo picker, also with the names of a JPEG that iOS does not know', options, () => {
  for (const accept of ['image/*, .png', 'image/png,.png,image/jpeg,.jpg,.jpeg,.jfif', '.JFIF']) {
    const { photos, images, videos } = ask(accept)
    assert.deepEqual({ photos, images, videos }, { photos: true, images: true, videos: false }, accept)
  }
  for (const accept of ['image/*,.pdf', '.vrm', '']) assert.equal(ask(accept).photos, false, accept)
})

test('a file is right by its type or by its name', options, () => {
  assert.deepEqual(ask('.vrm,image/png', ['Model.VRM', 'application/octet-stream'], ['a', 'image/png'], ['a.zip', 'application/zip']).matches, [true, true, false])
  assert.deepEqual(ask('.jfif', ['photo', 'image/jpeg'], ['photo.jfif', '']).matches, [true, true])
  assert.deepEqual(ask('', ['a.zip', '']).matches, [true])
})
