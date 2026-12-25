// Puts the crates that this package changes into native/third_party. native/core/Cargo.toml takes them from there.
//
//   node scripts/patched-crates.mjs      before cargo is called by hand; the npm scripts do it themselves
//
// The archive is the one of crates.io, with the SHA-256 that Cargo.lock would have for it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadArchive } from '../../godot-js-runtime/scripts/bootstrap-deps.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const folder = path.join(root, 'native/third_party')
// Windows: its own tar. The one of Git Bash reads C: as a host name.
const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar'

/** The patches are in native/patches. `reason` is for THIRD_PARTY_NOTICES.md. */
export const PATCHED_CRATES = [
  {
    name: 'str0m',
    version: '0.26.0',
    sha256: '83d8ae460e1e5b327b60abc80ac8ef9c97f0ed8148d92df4c6e1294d9b8a58e0',
    patch: 'str0m-empty-messages.patch',
    reason: 'sends empty messages of data channels',
  },
]

async function prepare({ name, version, sha256, patch }) {
  const patchFile = path.join(root, 'native/patches', patch)
  const state = createHash('sha256').update(sha256).update(fs.readFileSync(patchFile)).digest('hex')
  const destination = path.join(folder, name)
  const marker = path.join(destination, '.patched')
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === state) return

  const archiveName = `${name}-${version}.crate`
  const url = `https://static.crates.io/crates/${name}/${archiveName}`
  const archive = await downloadArchive({ name, archiveName, url, sha256 }, path.join(folder, 'archives'))
  const staging = fs.mkdtempSync(path.join(folder, 'staging-'))
  try {
    // With the time of now (m): cargo compares times to see that a crate is a different one.
    execFileSync(TAR, ['-xzmf', archive, '-C', staging])
    const source = path.join(staging, `${name}-${version}`)
    execFileSync('git', ['apply', patchFile], { cwd: source, stdio: ['ignore', 'inherit', 'inherit'] })
    fs.writeFileSync(path.join(source, '.patched'), state)
    fs.rmSync(destination, { recursive: true, force: true })
    fs.renameSync(source, destination)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  console.log(`${name} ${version} with ${patch} is in ${path.relative(process.cwd(), destination)}`)
}

export async function preparePatchedCrates() {
  for (const crate of PATCHED_CRATES) await prepare(crate)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await preparePatchedCrates()
