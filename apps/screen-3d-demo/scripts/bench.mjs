// The time of a frame with 0, 1, 4 and 9 screens, still and moving, for both ways to make one. No window on a Mac.
//   node scripts/bench.mjs [forward_plus|mobile|gl_compatibility] [--runs 5] [--frames 200] [--no-build]
// Each run is a Godot of its own with the cases in another order. Let the computer rest meanwhile.
import { parseArgs } from 'node:util'
import { prepareDemo, runDemo } from './run.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { runs: { type: 'string', default: '5' }, frames: { type: 'string', default: '200' }, 'no-build': { type: 'boolean' }, json: { type: 'boolean' } },
})
const [renderer = 'forward_plus'] = positionals

const cases = [
  { route: 'nodes', screens: 0, moving: false, away: false },
  ...['nodes', 'page'].flatMap((route) => [
    ...[1, 4, 9].flatMap((screens) => [false, true].map((moving) => ({ route, screens, moving, away: false }))),
    { route, screens: 9, moving: true, away: true },
  ]),
]
const shuffled = (list) => list.map((item) => [Math.random(), item]).sort(([a], [b]) => a - b).map(([, item]) => item)
const at = (list, part) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * part))]
const name = ({ route, screens, moving, away }) =>
  screens ? `${screens} ${route === 'nodes' ? '<Screen3D>' : 'PageScreen3D'}, ${moving ? 'moving' : 'still'}${away ? ', out of view' : ''}` : 'no screen'

if (!values['no-build']) await prepareDemo()
const results = new Map(cases.map((item) => [name(item), []]))
for (let run = 0; run < Number(values.runs); run++) {
  const job = { frames: Number(values.frames), cases: shuffled(cases) }
  const output = await runDemo({ renderer, godotArguments: ['--disable-vsync'], env: { SCREEN_3D_BENCH: JSON.stringify(job) } })
  if (!output.includes('BENCH-DONE') || /ERROR/.test(output)) throw new Error(output)
  for (const [, line] of output.matchAll(/BENCH (\{.*\})/g)) {
    const result = JSON.parse(line)
    results.get(name(result)).push(result)
  }
}
if (values.json) console.log(JSON.stringify(Object.fromEntries(results)))

const ms = (value) => value.toFixed(2)
/** The middle of the runs, and the lowest and highest run. */
const over = (list) => `${ms(at(list, 0.5))} (${ms(Math.min(...list))}–${ms(Math.max(...list))})`
console.log(`${renderer}, ${values.runs} runs of ${values.frames} frames, milliseconds: middle run (lowest–highest run)\n`)
console.log('| Screens | Frame, median | Frame, 95 % are faster | Slowest frame | Vue | Graphics card, median |\n|---|---|---|---|---|---|')
for (const [label, runs] of results) {
  const each = (key, part) => over(runs.map((run) => at(run[key], part)))
  console.log(`| ${label} | ${each('frame', 0.5)} | ${each('frame', 0.95)} | ${each('frame', 1)} | ${runs[0].vue.length ? each('vue', 0.5) : '–'} | ${runs.some((run) => at(run.gpu, 0.5)) ? each('gpu', 0.5) : 'not told'} |`)
}
