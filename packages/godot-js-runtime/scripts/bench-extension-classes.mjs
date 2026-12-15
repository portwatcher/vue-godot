// Benchmarks generated classes against classes that godot-js-runtime reflects from
// ClassDB at run time (classes of other GDExtensions), on one or more
// official Godot executables, optionally next to a baseline godot-js-runtime build.
//
//   node scripts/bench-extension-classes.mjs --godot <bin> [--godot <bin>]
//        [--baseline-addon <addons/godot_js_runtime of another build>] [--runs 3]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from './godot-command.mjs'
import { stageExtensionFixture } from './smoke-stock-godot.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const packageRoot = path.resolve(path.dirname(scriptPath), '..')
const RESULT_MARKER = '[godot-js-runtime-bench]'

function parseArgs(argv) {
  const options = { godot: [], baselineAddon: undefined, runs: 3 }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    const value = argv[index + 1]
    if (argument === '--godot' && value) {
      options.godot.push(path.resolve(value))
      index++
    } else if (argument === '--baseline-addon' && value) {
      options.baselineAddon = path.resolve(value)
      index++
    } else if (argument === '--runs' && value) {
      options.runs = Number(value)
      index++
    } else {
      throw new Error(`Unknown or incomplete option: ${argument}`)
    }
  }
  if (options.godot.length === 0 && process.env.GODOT_BIN) {
    options.godot.push(process.env.GODOT_BIN)
  }
  if (options.godot.length === 0) {
    throw new Error('Pass --godot <official Godot executable> or set GODOT_BIN')
  }
  return options
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]
}

function runBench(godot, projectRoot) {
  const result = spawnSync(
    godot,
    godotCommandArguments([
      '--headless',
      '--path',
      projectRoot,
      'res://bench.tscn',
      '--quit-after',
      '3000',
    ]),
    { encoding: 'utf-8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 },
  )
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const line = output
    .split(/\r?\n/)
    .find((entry) => entry.includes(`${RESULT_MARKER} {`))
  if (!line) {
    throw new Error(`benchmark printed no result\n${output}`)
  }
  return JSON.parse(
    line.slice(line.indexOf(RESULT_MARKER) + RESULT_MARKER.length),
  )
}

function measure(godot, addonRoot, runs) {
  const projectRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-extension-bench-'),
  )
  try {
    stageExtensionFixture(projectRoot, { addonRoot })
    const samples = []
    for (let run = 0; run < runs; run++)
      samples.push(runBench(godot, projectRoot))
    const merged = { godot: samples[0].godot }
    for (const key of Object.keys(samples[0])) {
      if (key !== 'godot')
        merged[key] = median(samples.map((sample) => sample[key]))
    }
    return merged
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true })
  }
}

const options = parseArgs(process.argv.slice(2))
const builds = [['this build', path.join(packageRoot, 'addon/godot_js_runtime')]]
if (options.baselineAddon) builds.push(['baseline', options.baselineAddon])
const rows = []
for (const godot of options.godot) {
  for (const [label, addonRoot] of builds) {
    rows.push({ build: label, ...measure(godot, addonRoot, options.runs) })
  }
}
const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
const format = (value) =>
  typeof value === 'number'
    ? Number.isInteger(value)
      ? String(value)
      : value.toFixed(1)
    : String(value ?? '-')
console.log(`| ${columns.join(' | ')} |`)
console.log(`| ${columns.map(() => '---').join(' | ')} |`)
for (const row of rows) {
  console.log(`| ${columns.map((column) => format(row[column])).join(' | ')} |`)
}
