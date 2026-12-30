// Gets the newest released godot-js-runtime, for a workflow that runs suites and does not change the runtime.
//
//   GH_TOKEN=<token> node scripts/setup-runtime-release.mjs
//
// It needs the program `gh`. The add-on is then in .cache/godot-js-runtime-release/<tag>, after a check of its SHA-256.
// In a workflow GODOT_JS_RUNTIME_ADDON says so to the next steps.
import fs from 'node:fs'
import path from 'node:path'
import { repoRoot } from './smoke-utils.mjs'
import { installRuntimeRelease } from './utils/runtime-release.mjs'
import { runChecked } from './utils/zip.mjs'

const gh = (label, ...args) => runChecked('gh', args, label, { cwd: repoRoot }).stdout

const releases = JSON.parse(gh('List of the releases', 'release', 'list', '--limit', '200', '--json', 'tagName'))
const tag = releases.map(({ tagName }) => tagName).find((name) => name.startsWith('godot-js-runtime-v'))
if (!tag) throw new Error('No release of godot-js-runtime')

const directory = path.join(repoRoot, '.cache/godot-js-runtime-release', tag)
gh('Download', 'release', 'download', tag, '--dir', directory, '--clobber', '--pattern', '*.zip', '--pattern', 'SHA256SUMS')
const archive = fs.readdirSync(directory).find((name) => name.endsWith('.zip'))
console.log(`[setup-runtime-release] ${tag}: ${installRuntimeRelease(directory, path.join(directory, archive))}`)

const addon = path.join(directory, 'addons/godot_js_runtime')
console.log(`GODOT_JS_RUNTIME_ADDON=${addon}`)
if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `GODOT_JS_RUNTIME_ADDON=${addon}\n`)
