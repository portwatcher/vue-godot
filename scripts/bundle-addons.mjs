// Makes one ZIP of all native add-ons for the Godot Asset Store: `addons/<name>/` for each one of addon-bundle.json.
//
//   node scripts/bundle-addons.mjs [--from <dir>] [--out <dir>]
//
// The archives come from the GitHub releases that addon-bundle.json names. With --from they come from `<dir>/<name>/`, which has
// a ZIP and its SHA256SUMS. It fails when a file that a .gdextension names is missing, or when an add-on lacks a platform that
// the runtime has: Godot prints a warning for that at each export. An add-on for some systems only says so with `include_tags`.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { missingLibraries } from './package-addon.mjs'
import { repoRoot } from './smoke-utils.mjs'
import { extractZip, runChecked } from './utils/zip.mjs'

const RELEASES = 'https://github.com/portwatcher/vue-godot/releases/download'
const RUNTIME = 'godot_js_runtime'

export const readBundle = () => JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts/addon-bundle.json'), 'utf-8'))

async function download(tag, name, folder) {
  const get = async (file) => {
    const response = await fetch(`${RELEASES}/${tag}/${file}`)
    if (!response.ok) throw new Error(`${response.status} for ${response.url}: is ${tag} released?`)
    fs.writeFileSync(path.join(folder, file), Buffer.from(await response.arrayBuffer()))
  }
  const version = /-v(\d[^-]*)/.exec(tag)[1]
  await get('SHA256SUMS')
  await get(`${name.replaceAll('_', '-')}-v${version}.zip`)
}

/** The one ZIP in `folder`, after a check of its hash. */
function checkedArchive(folder) {
  const archives = fs.readdirSync(folder).filter((file) => file.endsWith('.zip'))
  if (archives.length !== 1) throw new Error(`${archives.length} ZIPs in ${folder} instead of 1`)
  const archive = path.join(folder, archives[0])
  const hash = createHash('sha256').update(fs.readFileSync(archive)).digest('hex')
  const sums = fs.readFileSync(path.join(folder, 'SHA256SUMS'), 'utf-8').split('\n').map((line) => line.trim().split(/\s+/))
  if (!sums.some(([sum, file]) => sum === hash && file === archives[0])) throw new Error(`SHA-256 mismatch for ${archive}`)
  return archive
}

/** `{ keys, tags }` of an add-on: its platforms such as `windows.release.x86_64`, and its `include_tags`. Null without a .gdextension. */
function descriptor(addon) {
  const file = path.join(addon, `${path.basename(addon)}.gdextension`)
  if (!fs.existsSync(file)) return null
  const text = fs.readFileSync(file, 'utf-8')
  const tags = /^include_tags *= *PackedStringArray\((.*)\)/m.exec(text)?.[1]
  return {
    keys: [...text.matchAll(/^([\w.]+) *= *"res:/gm)].map((match) => match[1]),
    tags: tags && [...tags.matchAll(/"([^"]+)"/g)].map((match) => match[1]),
  }
}

/** The platforms of `reference` that `addon` neither has nor leaves out with `include_tags`. */
export function missingPlatforms(addon, reference) {
  const own = descriptor(addon)
  if (!own) return []
  return descriptor(reference).keys.filter((key) => !own.keys.includes(key) && (!own.tags || own.tags.includes(key.split('.')[0])))
}

export async function bundleAddons({ version, addons }, { from, out }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-bundle-'))
  try {
    const target = path.join(work, 'bundle/addons')
    fs.mkdirSync(target, { recursive: true })
    for (const [name, tag] of Object.entries(addons)) {
      const folder = from ? path.join(from, name) : path.join(work, 'zips', name)
      if (!from) {
        fs.mkdirSync(folder, { recursive: true })
        await download(tag, name, folder)
      }
      const unpacked = path.join(work, 'unpacked', name)
      fs.mkdirSync(unpacked, { recursive: true })
      extractZip(checkedArchive(folder), unpacked, `Extraction of ${name}`)
      // The runtime's archive starts with addons/, the others with the folder of the add-on.
      const source = [path.join(unpacked, 'addons', name), path.join(unpacked, name)].find((dir) => fs.existsSync(dir))
      if (!source) throw new Error(`No folder ${name} in the archive of ${tag}`)
      const addon = path.join(target, name)
      fs.renameSync(source, addon)
      // Releases from before package-addon.mjs did this.
      if (!fs.existsSync(path.join(addon, 'LICENSE'))) fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(addon, 'LICENSE'))
    }
    const problems = Object.keys(addons).flatMap((name) => {
      const addon = path.join(target, name)
      return [
        ...missingLibraries(addon).map((file) => `${name}: no file ${file}`),
        ...missingPlatforms(addon, path.join(target, RUNTIME)).map((key) => `${name}: no library for ${key}`),
      ]
    })
    if (problems.length > 0) throw new Error(`The bundle is not complete:\n${problems.join('\n')}`)
    fs.mkdirSync(out, { recursive: true })
    const archive = path.resolve(out, `vue-godot-addons-v${version}.zip`)
    fs.rmSync(archive, { force: true })
    // -y: a symbolic link in a framework stays one.
    runChecked('zip', ['-q', '-r', '-X', '-y', archive, 'addons', '-x', '*/.gitkeep', '*/.DS_Store'], 'zip', { cwd: path.dirname(target) })
    const hash = createHash('sha256').update(fs.readFileSync(archive)).digest('hex')
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${hash}  ${path.basename(archive)}\n`)
    return { archive, hash }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, out: { type: 'string', default: '.artifacts/addon-bundle' } } })
  const { archive, hash } = await bundleAddons(readBundle(), values)
  console.log(`${hash}  ${archive} (${(fs.statSync(archive).size / 1e6).toFixed(0)} MB)`)
}
