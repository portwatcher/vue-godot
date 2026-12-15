// Runs every engine configuration in fresh processes, interleaved, and writes
// results/raw.jsonl, results/summary.json and results/summary.md.
//   node scripts/run.mjs [--processes 5] [--samples 10] [--engines a,b] [--out results]
import { spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bin = path.join(root, 'build', 'bin')
const build = path.join(root, 'build')
const node = path.join(root, '.vendor', 'node', 'bin', 'node')

// --settle 1: after the workloads, wait 4 s with GC so allocators can return
// free pages, then report memory.footprint_settled.
const options = {
  processes: 5,
  samples: 10,
  engines: null,
  out: 'results',
  settle: 0,
}
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 2) {
  const key = argv[index].replace(/^--/, '')
  options[key] =
    key === 'engines'
      ? argv[index + 1].split(',')
      : key === 'out'
        ? argv[index + 1]
        : Number(argv[index + 1])
}

const bundles = (suffix) => [
  path.join(build, `vue-bundle${suffix}`),
  path.join(build, `vue-native-bundle${suffix}`),
  path.join(build, `outline-bundle${suffix}`),
]
const js = bundles('.js')

// Every configuration: label, command, arguments before the common ones, env.
const configurations = [
  {
    id: 'quickjs-ng',
    note: 'baseline, interpreter',
    command: path.join(bin, 'host_qjs'),
    bundles: js,
  },
  // PrimJS runs out of memory under the runtime's default 128 MB limit (see
  // the report); measured with 1 GB.
  {
    id: 'primjs',
    note: 'template interpreter, tracing GC; ES2019 bundles; 1 GB heap limit',
    command: path.join(bin, 'host_primjs'),
    bundles: bundles('-es2019.js'),
    env: { HOST_MEMORY_LIMIT_MB: '1024' },
  },
  {
    id: 'hermes-src',
    note: 'interpreter, source compiled at load',
    command: path.join(bin, 'host_hermes'),
    bundles: js,
  },
  {
    id: 'hermes',
    note: 'interpreter, hermesc -O bytecode',
    command: path.join(bin, 'host_hermes'),
    bundles: bundles('.hbc'),
  },
  {
    id: 'hermes-jit',
    note: 'experimental arm64 JIT, hermesc -O bytecode',
    command: path.join(bin, 'host_hermes_jit'),
    bundles: bundles('.hbc'),
    env: { HERMES_JIT: '1' },
  },
  {
    id: 'static-hermes',
    note: 'shermes -O ahead-of-time native code, untyped',
    command: path.join(bin, 'host_shermes'),
    bundles: js,
  },
  {
    id: 'jsc-nojit',
    note: 'system JavaScriptCore, process without allow-jit (as iOS apps)',
    command: path.join(bin, 'host_jsc'),
    bundles: js,
  },
  {
    id: 'jsc',
    note: 'system JavaScriptCore with allow-jit',
    command: path.join(bin, 'host_jsc_jit'),
    bundles: js,
  },
  {
    id: 'v8-jitless',
    note: 'V8 14.6 (Node 26.15.0) --jitless',
    command: node,
    prefix: [
      '--jitless',
      path.join(root, 'harness', 'run-v8.cjs'),
      'v8-jitless',
    ],
    bundles: js,
  },
  {
    id: 'v8',
    note: 'V8 14.6 (Node 26.15.0), all tiers',
    command: node,
    prefix: [path.join(root, 'harness', 'run-v8.cjs'), 'v8'],
    bundles: js,
  },
].filter(
  (configuration) =>
    !options.engines || options.engines.includes(configuration.id),
)

function loadAverage() {
  return os.loadavg()[0]
}

function runOnce(configuration) {
  const args = [
    ...(configuration.prefix ?? []),
    path.join(root, 'workloads', 'prelude.js'),
    path.join(root, 'workloads', 'bench-main.js'),
    ...configuration.bundles,
    String(options.samples),
    ...(options.settle ? ['', 'settle'] : []),
  ]
  const loadBefore = loadAverage()
  const started = process.hrtime.bigint()
  const result = spawnSync(configuration.command, args, {
    encoding: 'utf-8',
    env: { ...process.env, ...(configuration.env ?? {}) },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600_000,
  })
  const wallMs = Number(process.hrtime.bigint() - started) / 1e6
  const metrics = {}
  let done = false
  for (const line of (result.stdout ?? '').split('\n')) {
    if (!line.startsWith('@@')) continue
    const record = JSON.parse(line.slice(2))
    if (record.name === 'done') done = true
    else metrics[record.name] = record
  }
  if (!done) {
    throw new Error(
      `${configuration.id} failed (status ${result.status})\n${result.stdout}\n${result.stderr}`,
    )
  }
  return {
    engine: configuration.id,
    wallMs,
    loadBefore,
    loadAfter: loadAverage(),
    metrics,
  }
}

// Process start to exit for a script that prints one line (dyld, engine
// creation, prelude, teardown skipped with _exit).
function helloWall(configuration) {
  const hello = path.join(root, 'workloads', 'hello.js')
  const args = [
    ...(configuration.prefix ?? []),
    path.join(root, 'workloads', 'prelude.js'),
    hello,
  ]
  const samples = []
  for (let index = 0; index < 7; index++) {
    const started = process.hrtime.bigint()
    const result = spawnSync(configuration.command, args, {
      encoding: 'utf-8',
      env: { ...process.env, ...(configuration.env ?? {}) },
    })
    if (!String(result.stdout).includes('hello'))
      throw new Error(`${configuration.id} hello failed: ${result.stderr}`)
    samples.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  return samples
}

const quantile = (sorted, q) => {
  if (sorted.length === 0) return NaN
  const position = (sorted.length - 1) * q
  const low = Math.floor(position)
  const high = Math.ceil(position)
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low)
}
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    n: sorted.length,
    median: quantile(sorted, 0.5),
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  }
}

fs.mkdirSync(path.join(root, options.out), { recursive: true })
const rawPath = path.join(root, options.out, 'raw.jsonl')
fs.writeFileSync(rawPath, '')
const runs = []
for (let round = 0; round < options.processes; round++) {
  // Interleave: a different engine order in every round.
  const order = configurations.map((configuration, index) => ({
    configuration,
    key: (index * 7 + round * 3) % configurations.length,
  }))
  order.sort((a, b) => a.key - b.key)
  for (const { configuration } of order) {
    const run = runOnce(configuration)
    runs.push(run)
    fs.appendFileSync(rawPath, JSON.stringify(run) + '\n')
    process.stderr.write(
      `round ${round + 1}/${options.processes} ${configuration.id} ${run.wallMs.toFixed(0)} ms load ${run.loadBefore.toFixed(1)}\n`,
    )
  }
}
const hello = {}
for (const configuration of configurations)
  hello[configuration.id] = stats(helloWall(configuration))

// Per engine and metric: cold = first sample of each process, warm = the
// other samples of every process pooled. One-sample metrics: per process.
const summary = { machine: {}, engines: {}, hello }
for (const configuration of configurations) {
  const engineRuns = runs.filter((run) => run.engine === configuration.id)
  const metrics = {}
  for (const name of Object.keys(engineRuns[0].metrics)) {
    const unit = engineRuns[0].metrics[name].unit
    const perProcess = engineRuns.map((run) => run.metrics[name].samples)
    if (perProcess[0].length <= 1) {
      metrics[name] = {
        unit,
        all: stats(perProcess.map((samples) => samples[0])),
      }
    } else {
      metrics[name] = {
        unit,
        cold: stats(perProcess.map((samples) => samples[0])),
        warm: stats(perProcess.flatMap((samples) => samples.slice(1))),
      }
    }
  }
  summary.engines[configuration.id] = {
    note: configuration.note,
    load: stats(engineRuns.map((run) => (run.loadBefore + run.loadAfter) / 2)),
    metrics,
  }
}
summary.machine = {
  cpu: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], {
    encoding: 'utf-8',
  }).trim(),
  cores: os.cpus().length,
  memoryGB: Math.round(os.totalmem() / 2 ** 30),
  macos: execFileSync('sw_vers', ['-productVersion'], {
    encoding: 'utf-8',
  }).trim(),
  compiler: execFileSync('clang', ['--version'], { encoding: 'utf-8' }).split(
    '\n',
  )[0],
  processes: options.processes,
  samplesPerProcess: options.samples,
  date: new Date().toISOString(),
}
fs.writeFileSync(
  path.join(root, options.out, 'summary.json'),
  JSON.stringify(summary, null, 2),
)

// Markdown: one table per metric group, warm medians with p25-p75.
const format = (value) =>
  Math.abs(value) >= 100
    ? value.toFixed(0)
    : Math.abs(value) >= 10
      ? value.toFixed(1)
      : value.toFixed(2)
const cell = (s) =>
  s ? `${format(s.median)} (${format(s.p25)}–${format(s.p75)})` : '-'
const names = Object.keys(summary.engines[configurations[0].id].metrics)
const ids = configurations.map((configuration) => configuration.id)
let markdown = `# Engine measurements\n\n${summary.machine.cpu}, ${summary.machine.cores} cores, ${summary.machine.memoryGB} GB, macOS ${summary.machine.macos}, ${summary.machine.compiler}. ${options.processes} processes x ${options.samples} samples per engine, interleaved. Load average (1 min) during runs: ${ids.map((id) => `${id} ${format(summary.engines[id].load.median)}`).join(', ')}.\n\nCells: median (p25–p75). Warm = samples 2..n of every process; cold = first sample of each process.\n\n`
markdown += `| metric | unit | ${ids.join(' | ')} |\n| --- | --- | ${ids.map(() => '---').join(' | ')} |\n`
for (const name of names) {
  const unit = summary.engines[ids[0]].metrics[name].unit
  const kinds = summary.engines[ids[0]].metrics[name].warm
    ? ['warm', 'cold']
    : ['all']
  for (const kind of kinds) {
    const label = kind === 'all' ? name : `${name} (${kind})`
    markdown += `| ${label} | ${unit} | ${ids.map((id) => cell(summary.engines[id].metrics[name]?.[kind])).join(' | ')} |\n`
  }
}
markdown += `| process start to exit, hello script | ms | ${ids.map((id) => cell(hello[id])).join(' | ')} |\n`
fs.writeFileSync(path.join(root, options.out, 'summary.md'), markdown)
console.log(markdown)
