// Cost of the godot-js-runtime native boundary on official Godot (headless):
// method calls, property access, builtins and the native stages of a
// @vue-godot/desktop hit-region update (native/tests/fixtures/binding-bench).
// Runs alternate between this build and an optional baseline build.
//
//   node scripts/bench-binding.mjs --godot <bin> [--baseline-addon <addons/godot_js_runtime>]
//        [--runs 5] [--library debug|release]
//
// --library release points the staged add-on's debug entries at its release
// library (the editor binary loads the debug entry), so release builds can be
// measured with the official editor binary.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from './godot-command.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const packageRoot = path.resolve(path.dirname(scriptPath), '..')
const fixtureRoot = path.join(packageRoot, 'native/tests/fixtures/binding-bench')
const RESULT_MARKER = '[godot-js-runtime-binding-bench]'

function parseArgs(argv) {
  const options = {
    godot: undefined,
    baselineAddon: undefined,
    runs: 5,
    library: 'debug',
  }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    const value = argv[index + 1]
    if (argument === '--godot' && value) {
      options.godot = path.resolve(value)
    } else if (argument === '--baseline-addon' && value) {
      options.baselineAddon = path.resolve(value)
    } else if (argument === '--runs' && value) {
      options.runs = Number(value)
    } else if (argument === '--library' && (value === 'debug' || value === 'release')) {
      options.library = value
    } else {
      throw new Error(`Unknown or incomplete option: ${argument}`)
    }
    index++
  }
  options.godot ??= process.env.GODOT_BIN
  if (!options.godot) {
    throw new Error('Pass --godot <official Godot executable> or set GODOT_BIN')
  }
  if (!Number.isSafeInteger(options.runs) || options.runs < 1) {
    throw new Error('--runs must be a positive integer')
  }
  return options
}

// The descriptor with every `<platform>.debug...` entry pointing at the
// release library of that entry when the add-on has it (any architecture
// suffix of the release file is accepted).
export function releaseDescriptor(descriptor, binFiles) {
  return descriptor
    .split('\n')
    .map((line) => {
      const match = /^(\w+)\.debug((?:\.\w+)*) = "res:\/\/addons\/godot_js_runtime\/bin\/libgodot_js_runtime\.(\w+)\.template_debug\.[^"]*"$/.exec(
        line,
      )
      if (!match) return line
      const [, platform, suffix, libraryPlatform] = match
      const release = binFiles.find((file) =>
        file.startsWith(`libgodot_js_runtime.${libraryPlatform}.template_release.`),
      )
      return release
        ? `${platform}.debug${suffix} = "res://addons/godot_js_runtime/bin/${release}"`
        : line
    })
    .join('\n')
}

function quantile(values, fraction) {
  const sorted = [...values].sort((left, right) => left - right)
  const position = (sorted.length - 1) * fraction
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

// Pools the warm samples (all but the first of each run) of every metric:
// median, 25th and 75th percentile.
export function summarizeRuns(runs) {
  const pooled = new Map()
  for (const run of runs) {
    for (const [name, { unit, samples }] of Object.entries(run.results)) {
      const entry = pooled.get(name) ?? { unit, samples: [] }
      entry.samples.push(...(samples.length > 1 ? samples.slice(1) : samples))
      pooled.set(name, entry)
    }
  }
  return new Map(
    [...pooled].map(([name, { unit, samples }]) => [
      name,
      {
        unit,
        median: quantile(samples, 0.5),
        p25: quantile(samples, 0.25),
        p75: quantile(samples, 0.75),
      },
    ]),
  )
}

function stageProject(addonRoot, library) {
  const projectRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-binding-bench-'),
  )
  for (const file of fs.readdirSync(fixtureRoot)) {
    fs.copyFileSync(path.join(fixtureRoot, file), path.join(projectRoot, file))
  }
  const addonTarget = path.join(projectRoot, 'addons/godot_js_runtime')
  fs.cpSync(addonRoot, addonTarget, { recursive: true })
  if (library === 'release') {
    const descriptorPath = path.join(addonTarget, 'godot_js_runtime.gdextension')
    fs.writeFileSync(
      descriptorPath,
      releaseDescriptor(
        fs.readFileSync(descriptorPath, 'utf-8'),
        fs.readdirSync(path.join(addonTarget, 'bin')),
      ),
    )
  }
  return projectRoot
}

function runBench(godot, projectRoot) {
  const result = spawnSync(
    godot,
    godotCommandArguments(['--headless', '--path', projectRoot, 'res://bench.tscn']),
    { encoding: 'utf-8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 },
  )
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const line = output
    .split(/\r?\n/)
    .find((entry) => entry.includes(RESULT_MARKER))
  if (!line || line.includes(`${RESULT_MARKER} FAILED`)) {
    throw new Error(`binding benchmark failed\n${output.slice(-4000)}`)
  }
  return JSON.parse(line.slice(line.indexOf(RESULT_MARKER) + RESULT_MARKER.length))
}

function format(value) {
  const magnitude = Math.abs(value)
  return magnitude >= 100
    ? value.toFixed(0)
    : magnitude >= 10
      ? value.toFixed(1)
      : value.toFixed(2)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const builds = [['this build', path.join(packageRoot, 'addon/godot_js_runtime')]]
  if (options.baselineAddon) builds.push(['baseline', options.baselineAddon])
  const projects = builds.map(([label, addonRoot]) => [
    label,
    stageProject(addonRoot, options.library),
  ])
  try {
    for (const [, projectRoot] of projects) {
      spawnSync(
        options.godot,
        godotCommandArguments(['--headless', '--path', projectRoot, '--import']),
        { encoding: 'utf-8', timeout: 300_000 },
      )
    }
    const runs = new Map(projects.map(([label]) => [label, []]))
    let godotVersion = ''
    for (let run = 0; run < options.runs; run++) {
      for (const [label, projectRoot] of projects) {
        const result = runBench(options.godot, projectRoot)
        godotVersion = result.godot
        runs.get(label).push(result)
        process.stderr.write(`[bench-binding] ${label} run ${run + 1}/${options.runs}\n`)
      }
    }
    const summaries = projects.map(([label]) => [label, summarizeRuns(runs.get(label))])
    const names = [...new Set(summaries.flatMap(([, summary]) => [...summary.keys()]))]
    console.log(
      `Godot ${godotVersion}, ${options.library} library, ${options.runs} runs; median (p25–p75) of the warm samples`,
    )
    console.log('')
    console.log(`| metric | unit | ${summaries.map(([label]) => label).join(' | ')} |`)
    console.log(`| --- | --- | ${summaries.map(() => '---').join(' | ')} |`)
    for (const name of names) {
      const unit = summaries.find(([, summary]) => summary.has(name))[1].get(name).unit
      const cells = summaries.map(([, summary]) => {
        const entry = summary.get(name)
        if (!entry) return '—'
        return unit === 'value'
          ? String(entry.median)
          : `${format(entry.median)} (${format(entry.p25)}–${format(entry.p75)})`
      })
      console.log(`| ${name} | ${unit} | ${cells.join(' | ')} |`)
    }
  } finally {
    for (const [, projectRoot] of projects) {
      fs.rmSync(projectRoot, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
