// Runs calibration/calibrate-src.mjs in the real runtime: official Godot,
// headless (no window, dummy audio), with a godot-js-runtime add-on folder.
//   node scripts/calibrate.mjs --godot <Godot binary> --addon <addons/godot_js_runtime> [--runs 3]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const options = { runs: 3 }
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 2)
  options[argv[index].replace(/^--/, '')] = argv[index + 1]
if (!options.godot || !options.addon)
  throw new Error('Pass --godot <binary> --addon <addons/godot_js_runtime>')

const project = path.join(root, 'build', 'calibration-project')
fs.rmSync(project, { recursive: true, force: true })
fs.mkdirSync(project, { recursive: true })
for (const file of ['project.godot', 'calibrate.tscn']) {
  fs.copyFileSync(
    path.join(root, 'calibration', file),
    path.join(project, file),
  )
}
fs.cpSync(
  path.resolve(options.addon),
  path.join(project, 'addons', 'godot_js_runtime'),
  { recursive: true },
)
await build({
  entryPoints: [path.join(root, 'calibration', 'calibrate-src.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2020',
  mainFields: ['module', 'main'],
  external: ['godot'],
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  logLevel: 'warning',
  outfile: path.join(project, 'calibrate.mjs'),
})

const godotArgs = (extra) => [
  '--headless',
  '--path',
  project,
  ...extra,
  '-ApplePersistenceIgnoreState',
  'YES',
]
// First start imports the project.
spawnSync(options.godot, godotArgs(['--import']), {
  encoding: 'utf-8',
  timeout: 300_000,
})
const runs = []
for (let run = 0; run < Number(options.runs); run++) {
  const result = spawnSync(options.godot, godotArgs(['res://calibrate.tscn']), {
    encoding: 'utf-8',
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const line = output
    .split('\n')
    .find((entry) => entry.includes('[js-engine-eval-calibration]'))
  if (!line || line.includes('FAILED'))
    throw new Error(`calibration failed\n${output.slice(-4000)}`)
  runs.push(JSON.parse(line.slice(line.indexOf('{'))))
  process.stderr.write(`calibration run ${run + 1}/${options.runs}\n`)
}
const out = path.join(root, 'results', 'calibration.json')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(
  out,
  JSON.stringify(
    {
      godot: runs[0].godot,
      addon: path.basename(path.resolve(options.addon)),
      runs,
    },
    null,
    2,
  ),
)
console.log(out)
