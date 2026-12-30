import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SIGNED_PREFIX, makePack, signedBytes, verifyPack } from '../bin/vue-godot-update.mjs'
import { readZip, writeZip } from '../bin/zip.mjs'

const tool = fileURLToPath(new URL('../bin/vue-godot-update.mjs', import.meta.url))
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const key = pair()
const config = { app: 'org.example.app', version: 7, name: 'abc', nativeId: 'ff', publicKeys: [key.publicKey] }

function apk(settings = config, more = {}) {
  const files = {
    'AndroidManifest.xml': 'x',
    'lib/arm64-v8a/libgodot_android.so': 'x',
    'assets/vue_godot_update.json': JSON.stringify(settings),
    'assets/assets.sparsepck': 'x',
    'assets/project.binary': 'x',
    'assets/_cl_': 'x',
    'assets/addons/vuegodot_updater/updater.gdc': 'x',
    'assets/addons/other/other.gdextension': 'x',
    'assets/addons/other/plugin.gdc': 'plugin',
    'assets/.godot/uid_cache.bin': 'uids',
    'assets/dist/app.js': 'app '.repeat(1000),
    'assets/dist/noise.bin': randomBytes(5000),
    'assets/big.dat': 'big',
    ...more,
  }
  return writeZip(Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]))
}

test('a ZIP comes back as it was, and is the same for the same files', () => {
  const files = [['a/ü.txt', Buffer.from('text '.repeat(500))], ['b', randomBytes(3000)], ['empty', Buffer.alloc(0)]]
  const zip = writeZip(files)
  assert.deepEqual([...readZip(zip)].map(([name, read]) => [name, read()]), files)
  assert.deepEqual(writeZip(files), zip)
  const damaged = Buffer.from(zip)
  damaged[60] ^= 1
  assert.throws(() => [...readZip(damaged).values()].map((read) => read()))
  assert.throws(() => readZip(Buffer.from('nothing')), /Not a ZIP/)
})

test('the pack holds the files of the APK that a pack can replace', () => {
  const source = apk()
  const { pack, manifest } = makePack(source, ['*.dat'])
  const files = readZip(pack)
  assert.deepEqual([...files.keys()], ['.godot/uid_cache.bin', 'addons/other/plugin.gdc', 'dist/app.js', 'dist/noise.bin'])
  const assets = readZip(source)
  for (const [name, read] of files) assert.deepEqual(read(), assets.get(`assets/${name}`)())
  assert.deepEqual(JSON.parse(manifest), {
    format: 1, app: 'org.example.app', version: 7, name: 'abc', nativeId: 'ff',
    size: pack.length, sha256: createHash('sha256').update(pack).digest('hex'),
  })
})

test('a project that Godot exported as a ZIP makes the same pack as the APK', () => {
  const source = apk()
  const project = writeZip([...readZip(source)]
    .filter(([name]) => name.startsWith('assets/'))
    .map(([name, read]) => [name.slice('assets/'.length), read()]))
  assert.deepEqual(makePack(project, ['*.dat']).pack, makePack(source, ['*.dat']).pack)
})

test('an APK without good settings makes no pack', () => {
  assert.throws(() => makePack(writeZip([['assets/a', Buffer.from('a')]])), /include filter/)
  for (const wrong of [{ version: 1.5 }, { version: 0 }, { nativeId: '' }, { app: undefined }, { publicKeys: [] }, { publicKeys: [key.privateKey] }]) {
    assert.throws(() => makePack(apk({ ...config, ...wrong })), /vue_godot_update\.json/)
  }
  assert.throws(() => makePack(apk(), ['**']), /excluded/)
})

test('the prefix is the one of the add-on', () => {
  const script = fs.readFileSync(new URL('../addon/vuegodot_updater/updater.gd', import.meta.url), 'utf-8')
  assert.equal(JSON.parse(/^const SIGNED_PREFIX := (".*")$/m.exec(script)[1]), SIGNED_PREFIX)
})

test('nothing can switch the checks of the add-on off', () => {
  const script = fs.readFileSync(new URL('../addon/vuegodot_updater/updater.gd', import.meta.url), 'utf-8')
  const body = (name) => new RegExp(`^func ${name}\\(.*\\n((?:[\\t\\n].*\\n?|\\n)*)`, 'm').exec(script)[1]
  // The one setting that it reads: which scene to load first in a trial.
  const mainScene = 'ProjectSettings.get_setting_with_override("application/run/main_scene")'
  assert.equal(script.split(mainScene).length, 2)
  assert.ok(body('_try_main_scene').includes(mainScene))
  const code = script.replace(body('restart'), '').replace(mainScene, '')
  // No other place says how to run: a build type, a feature, a setting, an argument or the environment.
  assert.doesNotMatch(code, /is_debug_build|has_feature|get_environment|get_cmdline|get_setting|EngineDebugger|get_meta/)
  // One place mounts, and _boot() calls it only for packs that _is_usable() left.
  assert.equal(script.match(/load_resource_pack\(/g).length, 1)
  assert.match(body('_mount'), /load_resource_pack\(/)
  assert.equal(script.match(/[^\w]_mount\(_/g).length, 2)
  assert.match(body('_boot'), /if _state\.next != null and not _is_usable\(_state\.next\):[^]*if _state\.good != null and not _is_usable\(_state\.good\):[^]*_mount\(/)
  assert.match(body('_is_usable'), /^\tif not _is_signed\(signed\.manifest, signed\.signature\):\n\t\treturn false\n/)
  // The keys come from the app, and nothing changes them.
  assert.equal(script.match(/_config = /g).length, 1)
  assert.match(body('_boot'), /^\t_config = _read_config\(\)\n/)
  assert.equal(script.match(/\treturn true\n/g).length, 3)
})

test('verifyPack finds a wrong key, manifest and pack', () => {
  const { pack, manifest } = makePack(apk())
  const signature = sign('sha256', signedBytes(manifest), key.privateKey)
  const good = { pack, manifest, signature, keys: [pair().publicKey, key.publicKey] }
  verifyPack(good)
  assert.throws(() => verifyPack({ ...good, keys: [pair().publicKey] }), /No key/)
  assert.throws(() => verifyPack({ ...good, manifest: `${manifest} ` }), /No key/)
  assert.throws(() => verifyPack({ ...good, pack: Buffer.concat([pack, Buffer.from('x')]) }), /not the one/)
})

test('the commands work with a signature of openssl', { skip: spawnSync('openssl', ['version']).error ? 'openssl is not installed' : false }, () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-update-'))
  const file = (name) => path.join(folder, name)
  try {
    fs.writeFileSync(file('app.apk'), apk())
    fs.writeFileSync(file('private.pem'), key.privateKey)
    fs.writeFileSync(file('public.pem'), key.publicKey)
    execFileSync(process.execPath, [tool, 'pack', file('app.apk'), '--out', folder])
    execFileSync('openssl', ['dgst', '-sha256', '-sign', file('private.pem'), '-out', file('manifest.sig'), file('manifest.signed')])
    assert.equal(execFileSync(process.execPath, [tool, 'verify', folder, '--key', file('public.pem')], { encoding: 'utf-8' }), 'ok\n')
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
  assert.equal(spawnSync(process.execPath, [tool]).status, 2)
})
