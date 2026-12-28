import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const isMac = process.platform === 'darwin'
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vgcss-outlines-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
const file = (name) => fileURLToPath(new URL(name, import.meta.url))
const program = path.join(folder, 'apple-outlines')
if (isMac) {
  const frameworks = ['CoreText', 'CoreGraphics', 'CoreFoundation'].flatMap((name) => ['-framework', name])
  const built = spawnSync('c++', ['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', file('apple-outlines.cpp'), file('../native/src/apple_outlines.cpp'), ...frameworks, '-o', program], { encoding: 'utf8' })
  assert.equal(built.status, 0, built.stderr)
}
function run(family, weight, name) {
  const result = spawnSync(program, [family, String(weight), name, folder], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

// The Mac draws the letters of its own font and of the written one.
test('the written font has the letters of the system', { skip: isMac ? false : 'Core Text is a part of macOS' }, (t) => {
  for (const [weight, name] of [[400, 'PingFangSC-Regular'], [700, 'PingFangSC-Semibold']]) {
    const first = run('pingfang sc', weight, name)
    if (first.size === 0) return t.skip('this Mac has no PingFang')
    assert.ok(first.letters > 2000, `${first.letters} letters`)
    assert.equal(first.missing, 0)
    assert.ok(first.difference < 0.03, `${first.difference} of the ink of U+${first.worst.toString(16)} differs`)
    assert.ok(first.advance < 0.05, `a width is wrong by ${first.advance} of 48`)
    // The kept file is the same font.
    const kept = fs.readdirSync(folder).filter((entry) => entry.startsWith(name))
    assert.equal(kept.length, 1)
    assert.equal(fs.statSync(path.join(folder, kept[0])).size, first.size)
    assert.deepEqual(run('pingfang sc', weight, name), first)
  }
})

test('another font is not written', { skip: !isMac }, () => {
  assert.equal(run('helvetica', 400, 'Helvetica').size, 0)
})
