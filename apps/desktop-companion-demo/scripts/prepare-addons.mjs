// Put the GodotJS runtime and the vuegodot_desktop add-on into this project.
//   node scripts/prepare-addons.mjs [--godotjs-zip <release zip>]
// GodotJS comes from the in-tree native build when it exists, else from a
// verified release ZIP (default: .cache/godotjs-release/godot-4.8, filled by
// `gh release download godotjs-v0.0.2-godot-4.8` and checked against its SHA256SUMS).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractZip } from '../../../scripts/utils/zip.mjs'
import { installAddon } from '../../../packages/desktop/scripts/lib/godot.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(projectDir, '../..')
const inTreeGodotJs = path.join(repoRoot, 'packages/godot-js-runtime/addon/godotjs')

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function verifiedZip(zipPath) {
  const sums = path.join(path.dirname(zipPath), 'SHA256SUMS')
  if (!fs.existsSync(sums)) throw new Error(`Missing ${sums} next to ${zipPath}`)
  const expected = fs
    .readFileSync(sums, 'utf-8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name === path.basename(zipPath))?.[0]
  if (!expected || expected !== sha256(zipPath)) throw new Error(`SHA-256 mismatch for ${zipPath}`)
  return zipPath
}

function installGodotJs(zipOption) {
  const destination = path.join(projectDir, 'addons/godotjs')
  const builtFrameworks = fs.existsSync(path.join(inTreeGodotJs, 'bin')) &&
    fs.readdirSync(path.join(inTreeGodotJs, 'bin')).some((name) => name.includes('macos') && name.endsWith('.framework'))
  if (!zipOption && builtFrameworks) {
    fs.rmSync(destination, { recursive: true, force: true })
    fs.cpSync(inTreeGodotJs, destination, { recursive: true })
    return 'in-tree build'
  }
  const zipPath = verifiedZip(path.resolve(zipOption ?? path.join(repoRoot, '.cache/godotjs-release/godot-4.8/godotjs-v0.0.2.zip')))
  const marker = path.join(destination, '.release-sha256')
  const hash = sha256(zipPath)
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf-8').trim() === hash) return `release ${path.basename(zipPath)} (cached)`
  fs.rmSync(destination, { recursive: true, force: true })
  extractZip(zipPath, projectDir, 'GodotJS release extraction')
  fs.writeFileSync(marker, `${hash}\n`)
  return `release ${path.basename(zipPath)}`
}

const zipIndex = process.argv.indexOf('--godotjs-zip')
const godotJsSource = installGodotJs(zipIndex > 0 ? process.argv[zipIndex + 1] : undefined)
installAddon(projectDir)
fs.mkdirSync(path.join(projectDir, '.godot'), { recursive: true })
fs.writeFileSync(
  path.join(projectDir, '.godot/extension_list.cfg'),
  'res://addons/godotjs/godotjs.gdextension\nres://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n',
)
console.log(`[prepare-addons] GodotJS from ${godotJsSource}; vuegodot_desktop from packages/desktop`)
