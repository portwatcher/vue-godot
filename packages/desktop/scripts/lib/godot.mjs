// Shared helpers of the desktop package scripts: find the official Godot
// executable and copy the built add-on into a project.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertOfficialGodotExecutable } from '../../../godot-js-runtime/scripts/godot-command.mjs'

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const repoRoot = path.resolve(packageRoot, '../..')
export const addonSource = path.join(packageRoot, 'addon/vuegodot_desktop')

export function findGodotExecutable(env = process.env) {
  if (env.GODOT_BIN) return env.GODOT_BIN
  const cache = path.join(repoRoot, '.cache/godot-official')
  if (!fs.existsSync(cache)) return null
  const versions = fs.readdirSync(cache).sort().reverse()
  for (const version of versions) {
    for (const key of ['macos-arm64', 'macos-universal', 'macos-x86_64']) {
      const candidate = path.join(cache, version, key, 'Godot.app/Contents/MacOS/Godot')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return null
}

export function requireGodotExecutable() {
  const executable = findGodotExecutable()
  if (!executable) {
    throw new Error('Set GODOT_BIN or run `npm run setup:godot` to install the official Godot editor.')
  }
  return { executable, version: assertOfficialGodotExecutable(executable) }
}

export function installAddon(projectDir) {
  const binDir = path.join(addonSource, 'bin')
  const built = fs.existsSync(binDir) && fs.readdirSync(binDir).some((name) => name.endsWith('.framework'))
  if (!built) {
    throw new Error('Build the add-on first: npm run build:native --workspace=packages/desktop')
  }
  const target = path.join(projectDir, 'addons/vuegodot_desktop')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(addonSource, target, { recursive: true })
  return target
}
