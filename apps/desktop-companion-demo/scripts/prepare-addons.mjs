// Put godot-js-runtime and the vuegodot_desktop add-on into this project.
//   node scripts/prepare-addons.mjs [--runtime-zip <release zip>]
// The runtime comes from the in-tree native build when it has a macOS
// framework, else from a verified release ZIP. Default ZIP:
// .cache/godot-js-runtime-release/godot-4.8/godot-js-runtime-v<RUNTIME_RELEASE>.zip, filled by
//   gh release download godot-js-runtime-v<RUNTIME_RELEASE>-godot-4.8 \
//     -p 'godot-js-runtime-v<RUNTIME_RELEASE>.zip' -p SHA256SUMS
// and checked against its SHA256SUMS.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { universalReleaseArchiveName } from '../../../packages/godot-js-runtime/scripts/platform-matrix.mjs'
import { installBuiltRuntime } from '../../../scripts/smoke-utils.mjs'
import { extractZip } from '../../../scripts/utils/zip.mjs'
import { installAddon } from '../../../packages/desktop/scripts/lib/godot.mjs'

/** The godot-js-runtime release the demo uses without an in-tree build. */
const RUNTIME_RELEASE = '0.1.0'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(projectDir, '../..')
const runtimeAddonDir = path.join(projectDir, 'addons/godot_js_runtime')
const inTreeRuntimeBin = path.join(repoRoot, 'packages/godot-js-runtime/addon/godot_js_runtime/bin')
// The runtime's name before the rename (GodotJS 0.0.x). Godot loads every
// add-on, and godot-js-runtime does not start while this one is installed.
const legacyRuntimeAddonDir = path.join(projectDir, 'addons/godotjs')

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

function installRuntime(zipOption) {
  fs.rmSync(legacyRuntimeAddonDir, { recursive: true, force: true })
  const builtFrameworks =
    fs.existsSync(inTreeRuntimeBin) &&
    fs.readdirSync(inTreeRuntimeBin).some((name) => name.includes('macos') && name.endsWith('.framework'))
  if (!zipOption && builtFrameworks) {
    fs.rmSync(runtimeAddonDir, { recursive: true, force: true })
    installBuiltRuntime(projectDir)
    return 'in-tree build'
  }
  const defaultZip = path.join(repoRoot, '.cache/godot-js-runtime-release/godot-4.8', universalReleaseArchiveName(RUNTIME_RELEASE))
  const zipPath = verifiedZip(path.resolve(zipOption ?? defaultZip))
  const marker = path.join(runtimeAddonDir, '.release-sha256')
  const hash = sha256(zipPath)
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf-8').trim() === hash) return `release ${path.basename(zipPath)} (cached)`
  fs.rmSync(runtimeAddonDir, { recursive: true, force: true })
  extractZip(zipPath, projectDir, 'godot-js-runtime release extraction')
  fs.writeFileSync(marker, `${hash}\n`)
  return `release ${path.basename(zipPath)}`
}

function descriptorOf(addonDir) {
  const name = fs.readdirSync(addonDir).find((entry) => entry.endsWith('.gdextension'))
  if (!name) throw new Error(`No .gdextension in ${addonDir}`)
  return `res://${path.relative(projectDir, path.join(addonDir, name)).split(path.sep).join('/')}`
}

const zipIndex = process.argv.indexOf('--runtime-zip')
const runtimeSource = installRuntime(zipIndex > 0 ? process.argv[zipIndex + 1] : undefined)
const desktopAddonDir = installAddon(projectDir)
fs.mkdirSync(path.join(projectDir, '.godot'), { recursive: true })
// Both extensions listed before the first import: Godot 4.8 crashes when it
// discovers a new GDExtension during an import.
fs.writeFileSync(
  path.join(projectDir, '.godot/extension_list.cfg'),
  `${descriptorOf(runtimeAddonDir)}\n${descriptorOf(desktopAddonDir)}\n`,
)
console.log(`[prepare-addons] godot-js-runtime from ${runtimeSource}; vuegodot_desktop from packages/desktop`)
