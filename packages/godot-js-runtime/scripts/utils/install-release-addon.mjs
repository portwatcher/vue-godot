import fs from 'node:fs'
import path from 'node:path'

import { extractZip } from '../../../../scripts/utils/zip.mjs'

export function installReleaseAddon(project, releaseDirectory) {
  const archives = fs
    .readdirSync(releaseDirectory)
    .filter((name) => /^godot-js-runtime-v[^/]+\.zip$/.test(name))
  if (archives.length !== 1) {
    throw new Error(`Expected one godot-js-runtime ZIP, found ${archives.length}`)
  }
  extractZip(
    path.join(releaseDirectory, archives[0]),
    project,
    'godot-js-runtime manual-copy extraction',
  )
}
