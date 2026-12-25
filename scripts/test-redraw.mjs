// Proves that `application/run/low_processor_mode` loses no picture: Godot then draws only when something changed, and
// everything that moves must still move as evenly as before.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=<folder of the add-on> node scripts/test-redraw.mjs [--seconds 1] [--rounds 4]
//     [--fps 60] [--renderer forward_plus] [--only video,rest] [--out file.json]
//
// The window lies behind all others, where macOS does not hold it to the pace of the display, so a clock with `--fps`
// sets the pace. Needs the release library of `packages/css`.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { compileCss } from '../packages/css/dist/compiler/index.js'
import { FONT } from '../packages/css/scripts/lib.mjs'
import {
  artifacts,
  createProject,
  project,
  VIEWPORT,
} from '../packages/dom/scripts/lib.mjs'
import { at, median } from './bench-webview-report.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: {
    seconds: { type: 'string', default: '0.7' },
    rounds: { type: 'string', default: '3' },
    fps: { type: 'string', default: '60' },
    renderer: { type: 'string', default: 'gl_compatibility' },
    only: { type: 'string', default: '' },
    out: { type: 'string', default: path.join(artifacts, 'redraw.out.json') },
  },
})

const CSS = `
.box { width: 120px; height: 80px; background: #46f; color: #fff }
.spin { animation: spin 2s linear infinite }
.fade { animation: fade 1s linear infinite alternate }
/* 200 px in a second: boxes stand on whole pixels, so a slow one has frames without any change. */
.slide { transition: transform 1.5s linear }
.slide.far { transform: translateX(300px) }
.list { height: 300px; overflow: auto }
.row { height: 60px; margin: 0; border-bottom: 1px solid #999 }
.field { width: 200px }
@keyframes spin { to { transform: rotate(360deg) } }
@keyframes fade { to { opacity: 0.2 } }
`
const table = (name, css) => {
  const file = path.join(artifacts, name)
  fs.writeFileSync(file, compileCss(css).table)
  return file
}

await createProject('../../../test/fixtures/redraw/main.ts', {
  settings: '[application]\nrun/low_processor_mode=true\n',
})
fs.copyFileSync(
  path.join(root, 'apps/html-demo/assets/demo-video.ogv'),
  path.join(project, 'video.ogv'),
)
const job = path.join(artifacts, 'redraw.job.json')
fs.rmSync(values.out, { force: true })
fs.writeFileSync(
  job,
  JSON.stringify({
    viewport: VIEWPORT,
    font: FONT,
    table: table('redraw.vgcss', CSS),
    ua: table(
      'redraw.ua.vgcss',
      fs.readFileSync(path.join(root, 'packages/css/src/ua.css'), 'utf8'),
    ),
    seconds: Number(values.seconds),
    rounds: Number(values.rounds),
    fps: Number(values.fps),
    only: values.only.split(',').filter(Boolean),
    out: values.out,
  }),
)
const env = { ...process.env }
if (process.platform === 'darwin') {
  // No icon in the Dock, no focus, and it draws when other windows cover it.
  const quiet = path.join(artifacts, 'quiet.dylib')
  fs.rmSync(quiet, { force: true })
  execFileSync('clang', [
    ...['-O2', '-dynamiclib', '-framework', 'AppKit', '-framework', 'Carbon'],
    ...['-o', quiet],
    path.join(root, 'test/fixtures/webview-race/godot/quiet.m'),
  ])
  env.DYLD_INSERT_LIBRARIES = quiet
}
let output = ''
const started = Date.now()
const child = spawn(
  process.env.GODOT_BIN,
  [
    ...['--path', project, '--audio-driver', 'Dummy'],
    ...['--resolution', VIEWPORT.join('x')],
    ...['--rendering-method', values.renderer],
    '--disable-vsync',
    '--',
    job,
  ],
  { env, timeout: 240_000 },
)
for (const stream of [child.stdout, child.stderr])
  stream.on('data', (data) => (output += data))
const status = await new Promise((done) =>
  child.on('close', (code, signal) => done(code ?? signal)),
)
if (!fs.existsSync(values.out))
  throw new Error(`Godot gave no answer (${status})\n${output}`)

const { setting, scenes, answers } = JSON.parse(
  fs.readFileSync(values.out, 'utf8'),
)
const failures = []
const check = (holds, message) => holds || failures.push(message)
check(setting === true, 'The project setting did not reach OS')

/** Frames in a second, and the time between two frames for most and for nearly all of them: the median of all rounds. */
const sum = (runs) => {
  const middle = (read) => median(runs.map(read).filter(Number.isFinite))
  return {
    rate: middle((run) => run.frames / run.seconds),
    middle: middle((run) => median(run.gaps)),
    late: middle((run) => at(run.gaps, 0.95)),
  }
}
const ms = (value) => (Number.isFinite(value) ? value.toFixed(1) : '–')
const loads = os.loadavg()[0].toFixed(0)
console.log(
  `${values.renderer}, ${values.fps} frames/s, ${((Date.now() - started) / 1000).toFixed(0)} s, load ${loads}\n`,
)
console.log(
  '| | frames/s, always | frames/s, on change | gap ms, always (95 %) | gap ms, on change (95 %) |\n|---|---|---|---|---|',
)
for (const [name, runs] of Object.entries(scenes)) {
  const [always, change] = [false, true].map((low) =>
    sum(runs.filter((run) => run.low === low)),
  )
  console.log(
    `| ${name} | ${always.rate.toFixed(1)} | ${change.rate.toFixed(1)} | ${ms(always.middle)} (${ms(always.late)}) | ${ms(change.middle)} (${ms(change.late)}) |`,
  )
  if (name === 'rest')
    check(change.rate < 1, `At rest it drew ${change.rate.toFixed(1)} frames/s`)
  else if (name === 'video')
    check(
      change.rate > always.rate * 0.9,
      `The video showed ${change.rate.toFixed(1)} pictures/s and not ${always.rate.toFixed(1)}`,
    )
  else if (name === 'caret of a field')
    check(
      Math.abs(change.middle - 530) < 50,
      `The caret changed every ${ms(change.middle)} ms and not every 530 ms`,
    )
  else {
    check(
      change.rate > always.rate * 0.95,
      `${name}: ${change.rate.toFixed(1)} frames/s and not ${always.rate.toFixed(1)}`,
    )
    // The end of a smooth scroll moves less than a pixel in a frame, so one frame can have nothing to draw.
    const spare = name === 'smooth scroll' ? 1000 / Number(values.fps) : 4
    check(
      change.late < always.late + spare,
      `${name}: 5 % of the frames come after ${ms(change.late)} ms and not ${ms(always.late)}`,
    )
  }
}
const [always, change] = [false, true].map((low) =>
  answers.filter((run) => run.low === low).flatMap((run) => run.ms),
)
console.log(
  `| from a change to its picture, ms | | | ${ms(median(always))} (${ms(at(always, 0.95))}) | ${ms(median(change))} (${ms(at(change, 0.95))}) |`,
)
check(
  median(change) < median(always) + 4,
  `A change after some rest shows after ${ms(median(change))} ms and not ${ms(median(always))}`,
)
const log = output.split('\n').filter((line) => /ERROR|WARNING/.test(line))
if (log.length) console.log([...new Set(log)].slice(0, 5).join('\n'))
if (failures.length) {
  console.error(`\n${failures.map((line) => `FAIL ${line}`).join('\n')}`)
  process.exit(1)
}
console.log('\nNothing that moves loses a frame, and nothing is drawn at rest.')
