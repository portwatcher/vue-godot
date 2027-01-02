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
