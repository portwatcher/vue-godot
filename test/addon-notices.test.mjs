import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { repoRoot } from '../scripts/smoke-utils.mjs'

const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf-8')

/** The add-ons with a Rust core. */
const addons = [
  ['packages/css', 'vuegodot_css'],
  ['packages/webrtc', 'vuegodot_webrtc'],
]

for (const [directory, name] of addons) {
  const addon = `${directory}/addon/${name}`

  test(`the notices of ${name} name what is in Cargo.lock and the Rust toolchain`, () => {
    const notices = read(`${addon}/THIRD_PARTY_NOTICES.md`)
    const rows = notices.split('\n').filter((line) => line.startsWith('| ['))
    const crates = [...read(`${directory}/native/core/Cargo.lock`).matchAll(/name = "([^"]+)"\nversion = "([^"]+)"\nsource/g)]
    assert.ok(crates.length > 0)
    for (const [, crate, version] of crates) {
      const named = rows.filter((line) => line.startsWith(`| [${crate}]`))
      // A crate can be there twice, once in the libraries and once only for the tests.
      const other = new RegExp(`[ \\n]${crate}( ${version.replace(/[.+]/g, '\\$&')})?[,.]`)
      assert.ok(named.some((line) => line.includes(`| ${version} |`)) || other.test(notices), `${crate} ${version}`)
    }
    const [, rust] = /channel = "([^"]+)"/.exec(read(`${directory}/rust-toolchain.toml`))
    assert.ok(rows.some((line) => line.includes('Rust standard library') && line.includes(`| ${rust} |`)), `Rust ${rust}`)
  })

  test(`the notices of ${name} come with every text`, () => {
    const files = [...read(`${addon}/THIRD_PARTY_NOTICES.md`).matchAll(/`(licenses\/[^`]+)`/g)].map(([, file]) => file)
    assert.deepEqual([...new Set(files)].map((file) => path.basename(file)).sort(), fs.readdirSync(path.join(repoRoot, addon, 'licenses')).sort())
    assert.equal(read(`${addon}/licenses/godot-cpp-MIT.md`), read('packages/godot-js-runtime/licenses/godot-cpp-MIT.md'))
  })
}
