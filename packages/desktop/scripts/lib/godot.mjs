// Shared helpers of the desktop package scripts: find the official Godot
// executable and copy the built add-on into a project.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertOfficialGodotExecutable } from '../../../godot-js-runtime/scripts/godot-command.mjs'
import { resolveGodotCommand } from '../../../../scripts/smoke-utils.mjs'

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const repoRoot = path.resolve(packageRoot, '../..')
export const addonSource = path.join(packageRoot, 'addon/vuegodot_desktop')

/** GODOT_BIN or godot on PATH (shared resolver), else the editor that `npm run setup:godot` cached. */
export function findGodotExecutable() {
  const resolved = resolveGodotCommand()
  if (resolved) return resolved
  const cache = path.join(repoRoot, '.cache/godot-official')
  if (!fs.existsSync(cache)) return null
  const versions = fs.readdirSync(cache).sort().reverse()
  for (const version of versions) {
    const windows = path.join(cache, version, 'windows-x86_64')
    const found = fs.existsSync(windows) && fs.readdirSync(windows, { recursive: true }).find((name) => /console\.exe$/i.test(String(name)))
    if (found) return path.join(windows, String(found))
    const linux = path.join(cache, version, 'linux-x86_64')
    const editor = fs.existsSync(linux) && fs.readdirSync(linux).find((name) => /linux\.x86_64$/.test(name))
    if (editor) return path.join(linux, editor)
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
  const built = fs.existsSync(binDir) && fs.readdirSync(binDir).some((name) => /\.(?:framework|dll|so)$/.test(name))
  if (!built) {
    throw new Error('Build the add-on first: npm run build:native --workspace=packages/desktop')
  }
  const target = path.join(projectDir, 'addons/vuegodot_desktop')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(addonSource, target, { recursive: true })
  return target
}
