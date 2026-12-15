// Compact tables for the report from results/summary.json and
// results/calibration.json: warm medians with p25–p75, ratio to QuickJS-ng.
//   node scripts/report.mjs > results/report-tables.md
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const summary = JSON.parse(
  fs.readFileSync(path.join(root, 'results', 'summary.json'), 'utf-8'),
)
// The calibration with the add-on's template_release library (an exported
// app's library); see README.
const calibrationPath = path.join(
  root,
  'results',
  'calibration-template-release.json',
)
const calibration = fs.existsSync(calibrationPath)
  ? JSON.parse(fs.readFileSync(calibrationPath, 'utf-8'))
  : null
const ids = Object.keys(summary.engines)
const base = 'quickjs-ng'

const format = (value) =>
  !Number.isFinite(value)
    ? '-'
    : Math.abs(value) >= 100
      ? value.toFixed(0)
      : Math.abs(value) >= 10
        ? value.toFixed(1)
        : value.toFixed(2)
const get = (id, name, kind) => summary.engines[id].metrics[name]?.[kind]
const cell = (s) =>
  s ? `${format(s.median)} (${format(s.p25)}–${format(s.p75)})` : '-'

function table(title, rows, kind, { ratio = true } = {}) {
  let out = `### ${title}\n\n| | unit | ${ids.join(' | ')} |\n| --- | --- | ${ids.map(() => '---').join(' | ')} |\n`
  for (const [name, label] of rows) {
    const unit = summary.engines[base].metrics[name]?.unit ?? ''
    out += `| ${label} | ${unit} | ${ids.map((id) => cell(get(id, name, kind))).join(' | ')} |\n`
    if (ratio) {
      const b = get(base, name, kind)?.median
      out += `| ↳ × QuickJS-ng speed | | ${ids
        .map((id) => {
          const m = get(id, name, kind)?.median
          return b && m ? (b / m).toFixed(1) : '-'
        })
        .join(' | ')} |\n`
    }
  }
  return out + '\n'
}

let out = `Machine: ${summary.machine.cpu}, ${summary.machine.cores} cores, ${summary.machine.memoryGB} GB, macOS ${summary.machine.macos}, ${summary.machine.compiler}; ${summary.machine.processes} processes × ${summary.machine.samplesPerProcess} samples per engine, interleaved, ${summary.machine.date}. Load average (1 min, median per engine): ${ids.map((id) => `${id} ${format(summary.engines[id].load.median)}`).join(', ')}.\n\n`

out += table(
  'Native boundary (warm)',
  [
    ['boundary.call_number_args', 'call f(number, number) → number'],
    ['boundary.call_string_arg', 'call f(string) → number'],
    ['boundary.call_string_arg_and_return', 'call f(string) → string'],
    ['boundary.method_returning_string', 'method on wrapper → string'],
    ['boundary.property_read_string', 'accessor get → string'],
    ['boundary.call_object_arg', 'method(wrapper) → number'],
    ['boundary.property_get_number', 'accessor get → number'],
    ['boundary.property_set_number', 'accessor set number'],
    ['boundary.native_calls_js', 'native calls a JS function'],
    [
      'boundary.wrapped_object_create',
      'new wrapped object (+ later finalizer)',
    ],
  ],
  'warm',
  { ratio: false },
)

const workloads = [
  ['outline.50_bones_update', 'outline, 50 bones, one update'],
  ['vue_native.first_render', 'Vue first render (native tree)'],
  ['vue_native.mount_1000_rows', 'Vue mount 1000 rows (native tree)'],
  [
    'vue_native.large_tree_update_1000_rows',
    'Vue keyed reverse 1000 rows (native tree)',
  ],
  [
    'vue_native.patch_text_1000_rows',
    'Vue one text patch, 1000-row tree (native tree)',
  ],
  [
    'vue_native.mount_unmount_cycle',
    'Vue mount+unmount 2 labels (native tree)',
  ],
  ['vue.large_tree_update_1000_rows', 'Vue keyed reverse 1000 rows (JS mock)'],
  ['vue.patch_text_1000_rows', 'Vue one text patch (JS mock)'],
  ['vue.virtual_list_range', 'virtual list range'],
  ['json.parse_200kB', 'JSON.parse 200 kB'],
  ['json.stringify_200kB', 'JSON.stringify 200 kB'],
]
out += table('Workloads, warm', workloads, 'warm')
out += table(
  'Workloads, cold (first sample of each process)',
  workloads.slice(0, 6),
  'cold',
  { ratio: false },
)
out += table(
  'Start-up',
  [
    ['startup.first_line', 'engine created → first line of main script'],
    ['startup.vue_bundle_eval', 'evaluate the 232 kB Vue bundle'],
  ],
  'all',
  { ratio: false },
)
out += `| process start → exit, one-line script | ms | ${ids.map((id) => cell(summary.hello[id])).join(' | ')} |\n\n`
out += table(
  'Memory (process footprint above the figure before engine creation)',
  [
    ['memory.footprint_runtime_ready', 'engine + context + prelude'],
    ['memory.footprint_bundles_loaded', '+ both bundles evaluated'],
    [
      'memory.footprint_steady',
      'after all workloads, 1000-row tree mounted, after GC',
    ],
    ['memory.engine_heap_steady', 'engine-reported heap, steady'],
  ],
  'all',
  { ratio: false },
)

if (calibration) {
  const names = Object.keys(calibration.runs[0].results)
  out += `### Real runtime (godot-js-runtime de0f7be, template_release library) on Godot ${calibration.godot}, headless; ${calibration.runs.length} processes\n\n| metric | unit | median of samples 2..n (p25–p75) |\n| --- | --- | --- |\n`
  for (const name of names) {
    const all = calibration.runs.flatMap((run) =>
      run.results[name].samples.length > 1
        ? run.results[name].samples.slice(1)
        : run.results[name].samples,
    )
    const sorted = [...all].sort((a, b) => a - b)
    const q = (p) => sorted[Math.round((sorted.length - 1) * p)]
    out += `| ${name} | ${calibration.runs[0].results[name].unit} | ${format(q(0.5))} (${format(q(0.25))}–${format(q(0.75))}) |\n`
  }
}
console.log(out)
