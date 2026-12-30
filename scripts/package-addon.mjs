// Packs a native add-on for a GitHub release: the ZIP, SHA256SUMS and manifest.json.
//
//   node scripts/package-addon.mjs packages/<package>/addon/<name> --platform <platform>... [--out <dir>]
//
// The archive holds the folder <name> with the LICENSE of this repository, to unpack into addons/. On the tag
// `<name>-v<version>` the version is the tag's, else the one of plugin.cfg or of
// the package. It fails when a file that the .gdextension names is missing, or when
// its platforms are not the ones of --platform.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { repoRoot } from './smoke-utils.mjs'
import { runChecked } from './utils/zip.mjs'

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf-8'))

export function addonVersion(addonDir, ref = '') {
  const name = path.basename(addonDir)
  const pluginConfig = path.join(addonDir, 'plugin.cfg')
  const own = fs.existsSync(pluginConfig) ? /^version="([^"]+)"/m.exec(fs.readFileSync(pluginConfig, 'utf-8'))?.[1] : undefined
  const prefix = `refs/tags/${name}-v`
  if (!ref.startsWith(prefix)) return own ?? readJson(path.join(addonDir, '../../package.json')).version
  const version = ref.slice(prefix.length)
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Not a version: ${version}`)
  // The add-on reports the version of plugin.cfg at run time.
  if (own && own !== version) throw new Error(`The tag says ${version}, plugin.cfg says ${own}`)
  return version
}

/** The files that the .gdextension names and that do not exist. */
export function missingLibraries(addonDir) {
  const name = path.basename(addonDir)
  return fs.readdirSync(addonDir)
    .filter((file) => file.endsWith('.gdextension'))
    .flatMap((file) => [...fs.readFileSync(path.join(addonDir, file), 'utf-8').matchAll(new RegExp(`"res://addons/${name}/([^"]+)"`, 'g'))])
    .map((match) => match[1])
    .filter((file) => !fs.existsSync(path.join(addonDir, file)))
}

/** Platforms that only the .gdextension or only `platforms` names. The .gdextension has no architecture for a universal library. */
export function platformMismatch(addonDir, platforms) {
  const extensions = fs.readdirSync(addonDir).filter((file) => file.endsWith('.gdextension'))
  // An Android plugin without native code of its own.
  if (extensions.length === 0) return []
  const keys = extensions
    .flatMap((file) => [...fs.readFileSync(path.join(addonDir, file), 'utf-8').matchAll(/^(\w+)\.(?:debug|release)(?:\.threads)?(?:\.(\w+))? *=/gm)])
    .map(([, system, arch = 'universal']) => `${system}.${arch}`)
  return [...new Set([...keys, ...platforms])].filter((platform) => !keys.includes(platform) || !platforms.includes(platform))
}

export function packageAddon(addonDir, { platforms, out, ref = process.env.GITHUB_REF, gitCommit = process.env.GITHUB_SHA ?? null }) {
  const missing = missingLibraries(addonDir)
  if (missing.length > 0) throw new Error(`Missing in ${addonDir}: ${missing.join(', ')}`)
  const mismatch = platformMismatch(addonDir, platforms)
  if (mismatch.length > 0) throw new Error(`Not both in the .gdextension and in --platform: ${mismatch.join(', ')}`)
  const name = path.basename(addonDir)
  const version = addonVersion(addonDir, ref)
  const { godotCpp } = readJson(path.join(repoRoot, 'packages/godot-js-runtime/native/deps.lock.json')).dependencies
  fs.mkdirSync(out, { recursive: true })
  const archive = path.resolve(out, `${name.replaceAll('_', '-')}-v${version}.zip`)
  fs.rmSync(archive, { force: true })
  runChecked('zip', ['-q', '-r', '-X', archive, name, '-x', '*/.gitkeep', '*/.DS_Store'], 'zip', { cwd: path.dirname(addonDir) })
  if (!fs.existsSync(path.join(addonDir, 'LICENSE'))) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-license-'))
    fs.mkdirSync(path.join(work, name))
    fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(work, name, 'LICENSE'))
    runChecked('zip', ['-q', '-X', archive, `${name}/LICENSE`], 'zip', { cwd: work })
    fs.rmSync(work, { recursive: true })
  }
  const hash = createHash('sha256').update(fs.readFileSync(archive)).digest('hex')
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${hash}  ${path.basename(archive)}\n`)
  const manifest = {
    name, version, packageVersion: readJson(path.join(addonDir, '../../package.json')).version, gitCommit,
    godotMinimum: godotCpp.apiVersion, platforms,
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { archive, hash, manifest }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals: [addon], values } = parseArgs({
    allowPositionals: true,
    options: { platform: { type: 'string', multiple: true }, out: { type: 'string', default: '.artifacts/addon' } },
  })
  if (!addon || !values.platform) throw new Error('Usage: package-addon.mjs <addon dir> --platform <platform>... [--out <dir>]')
  const { archive, hash } = packageAddon(path.resolve(addon), { platforms: values.platform, out: values.out })
  console.log(`${hash}  ${archive}`)
}
