// Versions in the Info.plist of macOS framework bundles (macOS only).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** CFBundleVersion and CFBundleShortVersionString of every *.framework directly in `dir`. */
export function frameworkPlistVersions(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((entry) => entry.endsWith('.framework'))
    .map((entry) => {
      const plist = path.join(dir, entry, 'Resources', 'Info.plist')
      const read = (key) => {
        const result = spawnSync('plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf-8' })
        return result.status === 0 ? result.stdout.trim() : null
      }
      return { framework: entry, version: read('CFBundleVersion'), shortVersion: read('CFBundleShortVersionString') }
    })
}

/** Frameworks whose name contains `match` and whose plist versions differ from `expected`. */
export function staleFrameworks(dir, match, expected) {
  return frameworkPlistVersions(dir).filter(
    (entry) => entry.framework.includes(match) && (entry.version !== expected || entry.shortVersion !== expected),
  )
}
