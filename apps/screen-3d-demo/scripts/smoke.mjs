// Builds the demo and uses both screens with real input events, without a window.
//   node scripts/smoke.mjs                                         no display
//   PICTURES=<directory> node scripts/smoke.mjs --draw [renderer]  draws, and keeps what the camera sees
import { prepareDemo, runDemo } from './run.mjs'

const [option, renderer = 'forward_plus'] = process.argv.slice(2)
await prepareDemo()
const output = await runDemo({ env: { VUE_GODOT_SMOKE: '1' }, renderer: option === '--draw' ? renderer : null })
const errors = output.split('\n').filter((line) => /ERROR|\[console\.error\]|FAILED/.test(line))
if (errors.length || !output.includes('[vue-godot-smoke] screen-3d-demo passed')) {
  console.error(output)
  process.exitCode = 1
} else console.log(output.split('\n').filter((line) => line.includes('[vue-godot-smoke]')).join('\n'))
