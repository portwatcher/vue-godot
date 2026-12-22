// Installs a godot-js-runtime release ZIP into a project after checking it
// against the SHA256SUMS file next to it.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { extractZip } from './zip.mjs'

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** Returns a line for the log. Does nothing when this ZIP is already installed. */
export function installRuntimeRelease(projectDir, zipPath) {
  const name = path.basename(zipPath)
  const sums = path.join(path.dirname(zipPath), 'SHA256SUMS')
  if (!fs.existsSync(sums)) throw new Error(`Missing ${sums} next to ${zipPath}`)
  const expected = fs
    .readFileSync(sums, 'utf-8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === name)?.[0]
  const hash = sha256(zipPath)
  if (!expected || expected !== hash) throw new Error(`SHA-256 mismatch for ${zipPath}`)

  const addonDir = path.join(projectDir, 'addons/godot_js_runtime')
  const marker = path.join(addonDir, '.release-sha256')
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf-8').trim() === hash) return `release ${name} (cached)`
  fs.rmSync(addonDir, { recursive: true, force: true })
  extractZip(zipPath, projectDir, 'godot-js-runtime release extraction')
  fs.writeFileSync(marker, `${hash}\n`)
  return `release ${name}`
}
