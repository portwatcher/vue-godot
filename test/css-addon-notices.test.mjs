import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { repoRoot } from '../scripts/smoke-utils.mjs'

const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf-8')
const addon = 'packages/css/addon/vuegodot_css'

test('the notices of the CSS add-on name what is in Cargo.lock and the Rust toolchain', () => {
  const notices = read(`${addon}/THIRD_PARTY_NOTICES.md`)
  const rows = notices.split('\n').filter((line) => line.startsWith('| ['))
  const crates = [...read('packages/css/native/core/Cargo.lock').matchAll(/name = "([^"]+)"\nversion = "([^"]+)"\nsource/g)]
  assert.ok(crates.length > 0)
  for (const [, name, version] of crates) {
    const row = rows.find((line) => line.startsWith(`| [${name}]`))
    if (row) assert.ok(row.includes(`| ${version} |`), `${name} ${version}`)
    else assert.match(notices, new RegExp(`[ \\n]${name}[,.]`), name)
  }
  const [, rust] = /channel = "([^"]+)"/.exec(read('packages/css/rust-toolchain.toml'))
  assert.ok(rows.some((line) => line.includes('Rust standard library') && line.includes(`| ${rust} |`)), `Rust ${rust}`)
})

test('the notices of the CSS add-on come with every text', () => {
  const files = [...read(`${addon}/THIRD_PARTY_NOTICES.md`).matchAll(/`(licenses\/[^`]+)`/g)].map(([, file]) => file)
  assert.deepEqual([...new Set(files)].map((file) => path.basename(file)).sort(), fs.readdirSync(path.join(repoRoot, addon, 'licenses')).sort())
  assert.equal(read(`${addon}/licenses/godot-cpp-MIT.md`), read('packages/godot-js-runtime/licenses/godot-cpp-MIT.md'))
})
