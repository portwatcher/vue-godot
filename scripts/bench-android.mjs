// Installs exported APKs of test/fixtures/android-baseline on a device or
// emulator and prints a Markdown table of startup, frame, loop and memory
// numbers. Usage:
//   node scripts/bench-android.mjs [--serial <id>] [--runs 5] [--json out.json] <name=apk>...
// Without --serial it uses ANDROID_SERIAL or the only device that is connected.
// It reads only the lines of Godot from the log and does not clear the log.
// ANDROID_HOME gives adb; the default is the usual SDK folder.
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { adb, selectDevice } from './utils/adb.mjs'

const PACKAGE = 'org.vuegodot.baseline'

const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

/** `[baseline] {json}` lines with the device time (ms) of each. */
export function parseBaselineLog(text) {
  const events = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+\.\d+)\s.*?\[baseline\] (\{.*\})\s*$/.exec(line)
    if (match)
      events.push({ atMs: Number(match[1]) * 1000, ...JSON.parse(match[2]) })
  }
  return events
}

async function launch(activity, untilEvent) {
  adb('shell', 'am', 'force-stop', PACKAGE)
  await sleep(1500)
  const since = adb('shell', 'date', '+%s.%N').trim()
  const startedAt = Number(since) * 1000
  const output = adb('shell', 'am', 'start', '-W', '-n', activity)
  const displayedMs = Number(/TotalTime: (\d+)/.exec(output)?.[1])
  for (let attempt = 0; attempt < 120; attempt++) {
    const events = parseBaselineLog(
      // `-T` wants three decimals.
      adb(
        'logcat',
        '-d',
        ...['-T', since.replace(/(\.\d{3})\d*$/, '$1')],
        ...['-v', 'epoch', '-s', 'godot:V'],
      ),
    )
    const failed = events.find((event) => event.event === 'failed')
    if (failed) throw new Error(failed.message)
    if (events.some((event) => event.event === untilEvent)) {
      return { startedAt, displayedMs, events }
    }
    await sleep(500)
  }
  throw new Error(`no "${untilEvent}" in the log after 60 s`)
}

async function measure(apk, runs) {
  adb('install', '-r', '-g', apk)
  const activity = adb(
    'shell',
    'cmd',
    'package',
    'resolve-activity',
    '--brief',
    PACKAGE,
  )
    .trim()
    .split('\n')
    .pop()
  const starts = []
  for (let run = 0; run < runs; run++) {
    const { startedAt, displayedMs, events } = await launch(
      activity,
      'first-frame',
    )
    const find = (name) => events.find((event) => event.event === name)
    starts.push({
      displayedMs,
      firstFrameMs: find('first-frame').atMs - startedAt,
      mountMs: find('mounted').mountMs,
      runtimeInitMs: find('mounted').runtime.runtimeInitMs,
      moduleEvaluationMs: find('mounted').runtime.moduleEvaluationMs,
    })
  }
  const { events } = await launch(activity, 'done')
  const pssKb = Number(
    /TOTAL PSS:\s+(\d+)/.exec(adb('shell', 'dumpsys', 'meminfo', PACKAGE))?.[1],
  )
  adb('shell', 'am', 'force-stop', PACKAGE)
  return { apkBytes: fs.statSync(apk).size, pssKb, starts, events }
}

export function toRows({ apkBytes, pssKb, starts, events }) {
  const rows = [
    ['APK, MB', apkBytes / 1e6],
    [
      'Activity displayed, ms',
      median(starts.map((start) => start.displayedMs)),
    ],
    [
      'Start to the first drawn frame, ms',
      median(starts.map((start) => start.firstFrameMs)),
    ],
    ['Runtime start, ms', median(starts.map((start) => start.runtimeInitMs))],
    [
      'First module evaluation, ms',
      median(starts.map((start) => start.moduleEvaluationMs)),
    ],
    [
      'First Vue mount (200 rows), ms',
      median(starts.map((start) => start.mountMs)),
    ],
    ['PSS at the end, MB', pssKb / 1024],
  ]
  for (const event of events) {
    if (event.event === 'frames') {
      rows.push(
        [`${event.name}: fps`, event.fps],
        [`${event.name}: p95, ms`, event.p95Ms],
      )
    } else if (event.event === 'mount') {
      rows.push([`mount ${event.name}, ms`, event.ms])
    } else if (event.event === 'memory') {
      rows.push(['QuickJS heap, MB', event.quickJsBytes / 1048576])
      // Release templates do not count static memory and report 0.
      if (event.godotStaticBytes > 0) {
        rows.push(['Godot static memory, MB', event.godotStaticBytes / 1048576])
      }
    } else if (event.event === 'loops') {
      const { event: _event, atMs: _atMs, frames: _frames, ...loops } = event
      for (const [name, ms] of Object.entries(loops))
        rows.push([`${name}, ms`, ms])
    }
  }
  return rows
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(name)
    return index < 0 ? undefined : args.splice(index, 2)[1]
  }
  const runs = Number(option('--runs') ?? 5)
  const jsonPath = option('--json')
  const serial = option('--serial')
  if (args.length === 0)
    throw new Error('Give one or more name=path.apk arguments')
  selectDevice(serial)
  const results = {}
  for (const argument of args) {
    const [name, apk] = argument.split('=')
    results[name] = await measure(apk, runs)
  }
  if (jsonPath)
    fs.writeFileSync(jsonPath, `${JSON.stringify(results, null, 2)}\n`)
  const names = Object.keys(results)
  const tables = names.map((name) => new Map(toRows(results[name])))
  console.log(
    `| Metric | ${names.join(' | ')} |\n| --- |${' ---: |'.repeat(names.length)}`,
  )
  for (const metric of tables[0].keys()) {
    const cells = tables.map((table) => table.get(metric)?.toFixed(1) ?? '-')
    console.log(`| ${metric} | ${cells.join(' | ')} |`)
  }
}

if (process.argv[1] === import.meta.filename) {
  await main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
