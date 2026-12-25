// Puts the crates that this package changes into native/third_party. native/core/Cargo.toml takes them from there.
//
//   node scripts/patched-crates.mjs      before cargo is called by hand; the npm scripts do it themselves
//
// The archive is the one of crates.io, with the SHA-256 that Cargo.lock would have for it. The folder of a crate has the
// digest of its archive and patch in its name. It comes there complete, and nothing changes or removes it later, so
// builds at the same time cannot disturb each other.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadArchive } from '../../godot-js-runtime/scripts/bootstrap-deps.mjs'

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

/**
 * Changes the files of `source` as a unified diff says. Each hunk must be there exactly once. `git apply` is not enough:
 * in a folder that git ignores it can skip a file and report success.
 */
export function applyPatch(source, patch) {
  const files = patch.split(/^--- .*\n(?=\+\+\+ )/m).slice(1)
  if (files.length === 0) throw new Error('The patch has no files')
  for (const text of files) {
    const name = /^\+\+\+ b\/(\S+)/.exec(text)?.[1]
    if (!name) throw new Error(`The patch can only change files: ${text.split('\n', 1)[0]}`)
    const file = path.join(source, name)
    const hunks = [...text.matchAll(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@.*\n((?:[ +-].*\n)+)/gm)]
    if (hunks.length === 0 || hunks.length !== text.match(/^@@ /gm)?.length) throw new Error(`The patch of ${name} is damaged`)
    let content = fs.readFileSync(file, 'utf8')
    for (const [head, before = '1', after = '1', body] of hunks) {
      const lines = body.match(/.*\n/g)
      const side = (mark) => lines.filter((line) => line[0] === ' ' || line[0] === mark).map((line) => line.slice(1))
      const [old, changed] = [side('-'), side('+')]
      const place = head.split('\n', 1)[0]
      if (old.length !== Number(before) || changed.length !== Number(after)) throw new Error(`The patch of ${name} is damaged: ${place}`)
      const parts = content.split(old.join(''))
      if (parts.length !== 2) throw new Error(`The patch fits ${parts.length - 1} times in ${name}: ${place}`)
      content = parts.join(changed.join(''))
    }
    fs.writeFileSync(file, content)
  }
}

/** Resolves to the folder of the crate in native/third_party of `root`. */
export async function preparePatchedCrate({ name, version, sha256, patch }, root, registry = 'https://static.crates.io/crates') {
  const patchText = fs.readFileSync(path.join(root, 'native/patches', patch), 'utf8')
  const digest = createHash('sha256').update(sha256).update(patchText).digest('hex').slice(0, 12)
  const folder = path.join(root, 'native/third_party')
  const destination = path.join(folder, `${name}-${digest}`)
  const line = `${name} = { path = "../third_party/${name}-${digest}" }`
  if (!fs.readFileSync(path.join(root, 'native/core/Cargo.toml'), 'utf8').includes(`\n${line}\n`)) {
    throw new Error(`native/core/Cargo.toml needs this line for ${name} ${version} with ${patch}:\n${line}`)
  }
  if (fs.existsSync(destination)) return destination

  fs.mkdirSync(folder, { recursive: true })
  const staging = fs.mkdtempSync(path.join(folder, 'staging-'))
  try {
    const archiveName = `${name}-${version}.crate`
    const archive = await downloadArchive({ name, archiveName, url: `${registry}/${name}/${archiveName}`, sha256 }, staging)
    execFileSync(TAR, ['-xzf', archive, '-C', staging])
    const source = path.join(staging, `${name}-${version}`)
    applyPatch(source, patchText)
    try {
      fs.renameSync(source, destination)
    } catch (error) {
      // Another build was faster, and its folder is the same.
      if (!fs.existsSync(destination)) throw error
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return destination
}

export async function preparePatchedCrates() {
  for (const crate of PATCHED_CRATES) await preparePatchedCrate(crate, fileURLToPath(new URL('..', import.meta.url)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await preparePatchedCrates()
