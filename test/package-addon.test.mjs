import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addonVersion, packageAddon, platformMismatch } from '../scripts/package-addon.mjs'
import { zipEntries } from '../scripts/utils/zip.mjs'

function fixture(context, { plugin }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-addon-'))
  context.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const addon = path.join(root, 'addon/vuegodot_test')
  fs.mkdirSync(path.join(addon, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'package.json'), '{ "version": "0.0.9" }')
  fs.writeFileSync(path.join(addon, 'bin/.gitkeep'), '')
  fs.writeFileSync(path.join(addon, 'test.gdextension'), 'android.release.arm64 = "res://addons/vuegodot_test/bin/a.so"\n')
  if (plugin) fs.writeFileSync(path.join(addon, 'plugin.cfg'), `[plugin]\nversion="${plugin}"\n`)
  return { addon, out: path.join(root, 'out') }
}

test('the version comes from the tag, plugin.cfg or the package', (context) => {
  const withPlugin = fixture(context, { plugin: '0.0.1' }).addon
  const without = fixture(context, {}).addon
  assert.equal(addonVersion(withPlugin, 'refs/heads/develop'), '0.0.1')
  assert.equal(addonVersion(without, 'refs/heads/develop'), '0.0.9')
  assert.equal(addonVersion(without, 'refs/tags/vuegodot_test-v0.1.0'), '0.1.0')
  assert.throws(() => addonVersion(withPlugin, 'refs/tags/vuegodot_test-v0.0.2'), /plugin\.cfg says 0\.0\.1/)
  assert.throws(() => addonVersion(without, 'refs/tags/vuegodot_test-vnext'), /Not a version/)
})

test('a missing library stops the release', { skip: process.platform === 'win32' }, (context) => {
  const { addon, out } = fixture(context, {})
  const pack = () => packageAddon(addon, { platforms: ['android.arm64'], out, ref: '', gitCommit: 'abc' })
  assert.throws(pack, /bin\/a\.so/)
  fs.writeFileSync(path.join(addon, 'bin/a.so'), 'library')
  const { archive, hash, manifest } = pack()
  assert.equal(path.basename(archive), 'vuegodot-test-v0.0.9.zip')
  assert.deepEqual(zipEntries(archive).filter((entry) => !entry.endsWith('/')).sort(), ['vuegodot_test/LICENSE', 'vuegodot_test/bin/a.so', 'vuegodot_test/test.gdextension'])
  assert.equal(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf-8'), `${hash}  vuegodot-test-v0.0.9.zip\n`)
  assert.deepEqual([manifest.version, manifest.gitCommit, manifest.platforms], ['0.0.9', 'abc', ['android.arm64']])
})

test('the platforms of the release are the ones of the .gdextension', (context) => {
  const { addon } = fixture(context, {})
  const library = (key) => `${key} = "res://addons/vuegodot_test/bin/a"\n`
  const keys = ['macos.debug', 'macos.release', 'windows.debug.x86_64', 'windows.release.x86_64']
  fs.writeFileSync(path.join(addon, 'test.gdextension'), `[configuration]\ncompatibility_minimum = "4.8"\n[libraries]\n${keys.map(library).join('')}`)
  assert.deepEqual(platformMismatch(addon, ['macos.universal', 'windows.x86_64']), [])
  assert.deepEqual(platformMismatch(addon, ['macos.universal']), ['windows.x86_64'])
  assert.deepEqual(platformMismatch(addon, ['macos.universal', 'windows.x86_64', 'linux.x86_64']), ['linux.x86_64'])
  fs.writeFileSync(path.join(addon, 'test.gdextension'), library('web.release.threads.wasm32'))
  assert.deepEqual(platformMismatch(addon, ['web.wasm32']), [])
  fs.rmSync(path.join(addon, 'test.gdextension'))
  assert.deepEqual(platformMismatch(addon, ['android']), [])
})
