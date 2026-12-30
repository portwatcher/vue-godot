#!/usr/bin/env node
// Makes the pack of an exported app, and checks a signed one.
//
//   vue-godot-update pack <app.apk or project.zip> --out <folder> [--exclude <pattern>]...
//   vue-godot-update verify <folder> --key <public key.pem>...
//
// project.zip is what Godot writes with --export-pack, for an app that is no APK.
// `pack` writes three files: pack.zip, manifest.json, and manifest.signed, the exact bytes to sign:
//   openssl dgst -sha256 -sign <private key.pem> -out manifest.sig manifest.signed
// `verify` reads the same folder with manifest.sig, and does what the app will do.
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { readZip, writeZip } from './zip.mjs'

/** The first line of the signed bytes, as in updater.gd. */
export const SIGNED_PREFIX = 'vue-godot-update 1\n'
const CONFIG = 'vue_godot_update.json'
/** Read before a pack is mounted, or not part of the project. */
const NEVER = [
  CONFIG, 'assets.sparsepck', '_cl_', 'project.binary', 'dexopt/**', '.godot/extension_list.cfg',
  '**.gdextension', 'addons/vuegodot_updater/**',
]

/** `*` stays in a folder, `**` does not. */
function toRegExp(pattern) {
  const source = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*|\*/g, (stars) => (stars === '**' ? '.*' : '[^/]*'))
  return new RegExp(`^${source}$`)
}

export const signedBytes = (manifest) => Buffer.from(SIGNED_PREFIX + manifest)
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function checkConfig(config) {
  for (const field of ['app', 'name', 'nativeId']) {
    if (typeof config[field] !== 'string' || !config[field]) throw new Error(`${CONFIG} has no ${field}`)
  }
  if (!Number.isSafeInteger(config.version) || config.version < 1) throw new Error(`${CONFIG} has no valid version`)
  if (!Array.isArray(config.publicKeys) || config.publicKeys.length === 0) throw new Error(`${CONFIG} has no publicKeys`)
  // The app reads only this form; a certificate or a private key would switch updates off.
  for (const key of config.publicKeys) {
    if (!/^-----BEGIN PUBLIC KEY-----\n/.test(key)) throw new Error(`${CONFIG}: a public key must be a PEM text "BEGIN PUBLIC KEY"`)
    createPublicKey(key)
  }
}

/** The pack and the manifest of an APK, or of a ZIP of --export-pack. The files are byte for byte those of the export. */
export function makePack(exported, exclude = []) {
  const entries = readZip(exported)
  const folder = entries.has(CONFIG) ? '' : 'assets/'
  const assets = new Map([...entries]
    .filter(([name]) => name.startsWith(folder) && !name.endsWith('/'))
    .map(([name, read]) => [name.slice(folder.length), read]))
  if (!assets.has(CONFIG)) throw new Error(`The export has no ${CONFIG}. Add it to the include filter of the export preset.`)
  const config = JSON.parse(assets.get(CONFIG)().toString('utf-8'))
  checkConfig(config)
  const patterns = [...NEVER, ...exclude].map(toRegExp)
  const files = [...assets]
    .filter(([name]) => !patterns.some((pattern) => pattern.test(name)))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, read]) => [name, read()])
  if (files.length === 0) throw new Error('Every file is excluded')
  const pack = writeZip(files)
  const { app, version, name, nativeId } = config
  const manifest = JSON.stringify({ format: 1, app, version, name, nativeId, size: pack.length, sha256: sha256(pack) })
  return { pack, manifest, files, config }
}

export function verifyPack({ pack, manifest, signature, keys }) {
  const signed = signedBytes(manifest)
  if (!keys.some((key) => verifySignature('sha256', signed, createPublicKey(key), signature))) {
    throw new Error('No key fits the signature')
  }
  const { size, sha256: hash } = JSON.parse(manifest)
  if (size !== pack.length || hash !== sha256(pack)) throw new Error('The pack is not the one in the manifest')
}

function main() {
  const { positionals: [command, input], values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      exclude: { type: 'string', multiple: true, default: [] },
      key: { type: 'string', multiple: true, default: [] },
    },
  })
  if (command === 'pack' && input && values.out) {
    const { pack, manifest, files } = makePack(fs.readFileSync(input), values.exclude)
    fs.mkdirSync(values.out, { recursive: true })
    fs.writeFileSync(path.join(values.out, 'pack.zip'), pack)
    fs.writeFileSync(path.join(values.out, 'manifest.json'), manifest)
    fs.writeFileSync(path.join(values.out, 'manifest.signed'), signedBytes(manifest))
    console.log(`${files.length} files, ${pack.length} bytes\n${manifest}`)
  } else if (command === 'verify' && input && values.key.length > 0) {
    const read = (name) => fs.readFileSync(path.join(input, name))
    verifyPack({
      pack: read('pack.zip'), manifest: read('manifest.json').toString('utf-8'), signature: read('manifest.sig'),
      keys: values.key.map((file) => fs.readFileSync(file)),
    })
    console.log('ok')
  } else {
    console.error('Usage: vue-godot-update pack <app.apk or project.zip> --out <folder> [--exclude <pattern>]...\n       vue-godot-update verify <folder> --key <public key.pem>...')
    process.exitCode = 2
  }
}

// npm starts the command through a link.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main()
