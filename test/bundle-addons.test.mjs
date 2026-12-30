import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { bundleAddons, readBundle } from '../scripts/bundle-addons.mjs'
import { runChecked, zipEntries } from '../scripts/utils/zip.mjs'

const skip = process.platform === 'win32'

/** Release archives of a runtime for Linux and the web and of the add-on `vuegodot_test` with `lines` in its .gdextension. */
function releases(context, lines) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-bundle-test-'))
  context.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const add = (name, top, text) => {
    const addon = path.join(root, 'source', name, top, name)
    fs.mkdirSync(addon, { recursive: true })
    fs.writeFileSync(path.join(addon, `${name}.gdextension`), text(`"res://addons/${name}/lib"`))
    fs.writeFileSync(path.join(addon, 'lib'), 'library')
    const folder = path.join(root, 'from', name)
    fs.mkdirSync(folder, { recursive: true })
    runChecked('zip', ['-q', '-r', path.join(folder, 'a.zip'), '.'], 'zip', { cwd: path.join(root, 'source', name) })
    fs.writeFileSync(path.join(folder, 'SHA256SUMS'), `${createHash('sha256').update(fs.readFileSync(path.join(folder, 'a.zip'))).digest('hex')}  a.zip\n`)
  }
  add('godot_js_runtime', 'addons', (lib) => `linux.release.x86_64 = ${lib}\nweb.release.threads.wasm32 = ${lib}\n`)
  add('vuegodot_test', '', lines)
  const bundle = { version: '1.2.3', addons: { godot_js_runtime: 'a-v1.0.0', vuegodot_test: 'b-v1.0.0' } }
  return { from: path.join(root, 'from'), pack: () => bundleAddons(bundle, { from: path.join(root, 'from'), out: path.join(root, 'out') }) }
}

test('each add-on has its own folder and a license', { skip }, async (context) => {
  const { pack } = releases(context, (lib) => `include_tags = PackedStringArray("linux")\nlinux.release.x86_64 = ${lib}\n`)
  const { archive } = await pack()
  assert.equal(path.basename(archive), 'vue-godot-addons-v1.2.3.zip')
  assert.deepEqual(
    zipEntries(archive).filter((entry) => !entry.endsWith('/')).sort(),
    ['godot_js_runtime', 'vuegodot_test'].flatMap((name) => ['LICENSE', `${name}.gdextension`, 'lib'].map((file) => `addons/${name}/${file}`)).sort(),
  )
})

test('an add-on that would warn at an export stops the bundle', { skip }, async (context) => {
  await assert.rejects(releases(context, (lib) => `linux.release.x86_64 = ${lib}\n`).pack, /vuegodot_test: no library for web\.release\.threads\.wasm32$/)
  await assert.rejects(releases(context, () => 'include_tags = PackedStringArray("linux")\n').pack, /no library for linux\.release\.x86_64$/)
  await assert.rejects(releases(context, () => 'include_tags = PackedStringArray("ios")\nios.release = "res://addons/vuegodot_test/no"\n').pack, /no file no$/)
})

test('an archive that is not the released one stops the bundle', { skip }, async (context) => {
  const { from, pack } = releases(context, (lib) => `linux.release.x86_64 = ${lib}\nweb.release.threads.wasm32 = ${lib}\n`)
  fs.appendFileSync(path.join(from, 'vuegodot_test/a.zip'), 'more')
  await assert.rejects(pack, /SHA-256 mismatch/)
})

test('the bundle names the version of an add-on that has one of its own', () => {
  const { addons } = readBundle()
  for (const name of ['android', 'ios']) {
    const own = /^version="([^"]+)"/m.exec(fs.readFileSync(`packages/${name}/addon/vuegodot_${name}/plugin.cfg`, 'utf-8'))[1]
    assert.equal(addons[`vuegodot_${name}`], `vuegodot_${name}-v${own}`)
  }
})
