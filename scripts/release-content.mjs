// Compare what `npm pack` would publish now with the tarball npm serves for
// the same version. A package whose content changed while its version did not
// is skipped by release:publish ("already matches the registry"), so npm keeps
// the old content under that version.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { npmCommand, repoRoot, run } from './release-utils.mjs'

// package.json fields that change what a consumer gets or runs.
export const behaviourFields = [
  'name',
  'version',
  'type',
  'main',
  'module',
  'types',
  'typings',
  'exports',
  'imports',
  'bin',
  'browser',
  'sideEffects',
  'dependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'engines',
  'os',
  'cpu',
]
// Lifecycle scripts that run on the consumer's machine.
const installScripts = ['preinstall', 'install', 'postinstall', 'prepare']

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    )
  }
  return value
}

/** The behaviour of a package.json: the fields above and install scripts. */
export function packageJsonBehaviour(manifest) {
  const behaviour = {}
  for (const field of behaviourFields) {
    if (manifest[field] !== undefined) behaviour[field] = manifest[field]
  }
  const scripts = {}
  for (const name of installScripts) {
    if (manifest.scripts?.[name] !== undefined) scripts[name] = manifest.scripts[name]
  }
  if (Object.keys(scripts).length) behaviour.scripts = scripts
  return stable(behaviour)
}

/**
 * Compare two packed packages: `files` maps a path inside the package to its
 * sha256; `manifest` is the parsed package.json. Returns what differs; an empty
 * result means the same content.
 */
export function compareContents(local, published) {
  const added = []
  const removed = []
  const changed = []
  for (const [file, hash] of Object.entries(local.files)) {
    if (file === 'package.json') continue
    if (!(file in published.files)) added.push(file)
    else if (published.files[file] !== hash) changed.push(file)
  }
  for (const file of Object.keys(published.files)) {
    if (file !== 'package.json' && !(file in local.files)) removed.push(file)
  }
  const manifestFields = []
  const localBehaviour = packageJsonBehaviour(local.manifest)
  const publishedBehaviour = packageJsonBehaviour(published.manifest)
  for (const key of new Set([...Object.keys(localBehaviour), ...Object.keys(publishedBehaviour)])) {
    if (JSON.stringify(localBehaviour[key]) !== JSON.stringify(publishedBehaviour[key])) manifestFields.push(key)
  }
  return {
    same: added.length + removed.length + changed.length + manifestFields.length === 0,
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    manifestFields: manifestFields.sort(),
  }
}

/** One-line summary of a difference, for logs and errors. */
export function describeDifference(difference, limit = 6) {
  const part = (label, list) =>
    list.length ? `${label} ${list.slice(0, limit).join(', ')}${list.length > limit ? ` (+${list.length - limit})` : ''}` : ''
  return [
    part('changed', difference.changed),
    part('added', difference.added),
    part('removed', difference.removed),
    part('package.json', difference.manifestFields),
  ]
    .filter(Boolean)
    .join('; ')
}

/**
 * The preflight's failure for a package whose version equals the registry's:
 * null when the packed content is the same, else what to do.
 */
export function sameVersionContentFailure(name, version, difference) {
  if (difference.same) return null
  return `${name}@${version}: content changed since the published version but the version is the same (${describeDifference(difference)}); bump the version, or release:publish keeps the old content on npm`
}

function hashFiles(root) {
  const files = {}
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else files[path.relative(root, full).split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(full)).digest('hex')
    }
  }
  walk(root)
  return files
}

function packedContents(tarball, workDir) {
  const dest = fs.mkdtempSync(path.join(workDir, 'unpacked-'))
  const result = run('tar', ['-xzf', tarball, '-C', dest])
  if (result.status !== 0) throw new Error(`Unable to unpack ${tarball}\n${result.stderr}`)
  const root = path.join(dest, 'package')
  return { files: hashFiles(root), manifest: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) }
}

function packTo(args, cwd, dest, label) {
  const result = run(npmCommand, ['pack', ...args, '--json', '--pack-destination', dest], { cwd })
  if (result.status !== 0) throw new Error(`npm pack ${label} failed\n${result.stdout}\n${result.stderr}`)
  const [entry] = JSON.parse(result.stdout)
  return path.join(dest, entry.filename)
}

/**
 * Pack `dir` (built already) and fetch `name@version` from npm; compare their
 * contents. Packing the registry version downloads that tarball.
 */
export function comparePublishedContent({ name, dir, version }) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-content-'))
  try {
    const localDir = fs.mkdtempSync(path.join(workDir, 'local-'))
    const registryDir = fs.mkdtempSync(path.join(workDir, 'registry-'))
    const local = packedContents(packTo([], path.join(repoRoot, dir), localDir, name), workDir)
    const published = packedContents(packTo([`${name}@${version}`], workDir, registryDir, `${name}@${version}`), workDir)
    return compareContents(local, published)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}
