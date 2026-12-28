// The list of `bench-webview.mjs` in two frameworks that also run QuickJS and Taffy: NSH and PocketJS, beside vue-godot
// and the browsers. All of them run in turns, so that the load of the computer is the same for all.
//
//   RIVALS_HOME=~/.cache/rival-bench GODOT_BIN=… GODOT_JS_RUNTIME=… CHROME_BIN=… node scripts/bench-rivals.mjs
//     [--engines nsh,pocketjs,godot-vapor,godot,blink,webkit] [--starts 3] [--skip-build] [--picture]
//     [--out file.json] [--report a.json,b.json] [--short]
//
// `--short` measures only one class, reverse and rest, for a few minutes with a lit screen.
//
// `test/fixtures/rival-bench/README.md` says what starts and what ends each number.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { firstContent, printRivals, stepTimes } from './bench-rivals-report.mjs'

const { values } = parseArgs({
  options: {
    engines: {
      type: 'string',
      default: 'nsh,pocketjs,godot-vapor,godot,blink,webkit',
    },
    starts: { type: 'string', default: '3' },
    'skip-build': { type: 'boolean', default: false },
    picture: { type: 'boolean', default: false },
    out: { type: 'string', default: 'rivals.json' },
    report: { type: 'string' },
    short: { type: 'boolean', default: false },
  },
})
if (values.report) {
  printRivals(
    values.report
      .split(',')
      .flatMap((file) => JSON.parse(fs.readFileSync(file, 'utf8')).runs),
  )
  process.exit()
}

if (values.short) process.env.RIVAL_SHORT = '1'
// Only a report works without the packages of the repository.
const { artifacts, buildMacHosts, buildSite } =
  await import('./bench-webview-build.mjs')
const { buildRivals, meter, quiet, rivals, usageTool, work } =
  await import('./bench-rivals-build.mjs')

const names = values.engines.split(',')
if (!values['skip-build']) {
  buildRivals(names)
  if (names.some((name) => !rivals[name])) {
    const vapor = names.some((name) => name.endsWith('-vapor'))
    const { css } = await buildSite({ vapor })
    await buildMacHosts(css, { vapor })
  }
}

/** Longer than all steps together, which take 40 seconds. */
const LIMIT = 120_000
const sizeOf = (folder) =>
  Number(
    execFileSync('du', ['-sk', folder], { encoding: 'utf8' }).split('\t')[0],
  ) / 1024

/** One process of a rival. It does all steps by itself, and this script reads the counters when it says so. */
async function race(name) {
  const { command, args, env, size, pictures } = rivals[name]()
  const picture = path.join(work, name)
  if (values.picture && pictures)
    for (const [step, turns] of Object.entries(pictures))
      execFileSync(
        command,
        [
          ...args,
          ...['--frames', String(turns)],
          ...['--screenshot', `${picture}-${step}.png`],
        ],
        { env: { ...process.env, ...env }, stdio: 'ignore' },
      )
  const said = path.join(work, `${name}.jsonl`)
  fs.rmSync(said, { force: true })
  const usage = {}
  const [marks, errors] = [[], []]
  const facts = {}
  const started = Date.now()
  const child = spawn(command, args, {
    env: {
      ...process.env,
      ...env,
      DYLD_INSERT_LIBRARIES: `${quiet}:${meter}`,
      RIVAL_OUT: said,
      ...(values.picture && !pictures && { RIVAL_PICTURE: picture }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => (output = (output + data).slice(-4000)))
  const ended = new Promise((done) => child.on('close', done))
  child.on('error', (error) => errors.push(error.message))
  // Also when this script is interrupted.
  const kill = () => child.kill('SIGKILL')
  process.once('exit', kill)
  try {
    let read = 0
    while (!facts.turns) {
      if (errors.length) throw new Error(errors.pop())
      if (child.exitCode !== null || child.signalCode)
        throw new Error(`${name} ended by itself\n${output}`)
      if (Date.now() - started > LIMIT)
        throw new Error(
          `${name} is not ready, last mark ${marks.at(-1)?.mark}\n${output}`,
        )
      const text = fs.existsSync(said) ? fs.readFileSync(said, 'utf8') : ''
      const end = text.lastIndexOf('\n') + 1
      const lines = text.slice(read, end).split('\n').filter(Boolean)
      read = end
      for (const line of lines) {
        const fact = JSON.parse(line)
        if (!fact.mark) {
          Object.assign(facts, fact)
          continue
        }
        // NSH writes each line of the console to two places. The second one is nearer to the step.
        if (fact.mark === marks.at(-1)?.mark) marks.pop()
        marks.push(fact)
        const [, label] = /^use (.*)$/.exec(fact.mark) ?? []
        if (label)
          usage[label] = {
            time: Date.now(),
            processes: JSON.parse(
              execFileSync(usageTool, [String(child.pid)], {
                encoding: 'utf8',
              }),
            ),
          }
        if (fact.mark.startsWith('error')) errors.push(fact.mark)
      }
      // The page waits 250 ms after each mark that needs an answer.
      await wait(10)
    }
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM')
    const killer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await ended
    clearTimeout(killer)
    process.off('exit', kill)
  }
  return {
    engine: name,
    pid: child.pid,
    errors,
    started,
    start: {
      evaluated: marks[0].at,
      shown: firstContent(facts.turns, marks),
      elements: 143 * 7 + 1,
    },
    threads: stepTimes(marks),
    usage,
    views: facts.views,
    layers: facts.layers,
    size: sizeOf(size),
  }
}

/** One process of the race with the browsers, with its own script. */
async function raceBrowser(name) {
  const out = path.join(work, `${name}.json`)
  fs.rmSync(out, { force: true })
  const script = fileURLToPath(new URL('bench-webview.mjs', import.meta.url))
  const child = spawn(
    process.execPath,
    [
      script,
      ...['--engines', name, '--starts', '1', '--pages', 'list'],
      ...['--phases', 'steps,cost,idle', '--skip-build', '--out', out],
      ...(values.short ? ['--idle', '3'] : []),
      ...(values.picture ? ['--picture'] : []),
    ],
    // A group of its own: when this script is interrupted, its browser has to end too.
    { stdio: ['ignore', 'ignore', 'inherit'], detached: true },
  )
  const kill = () => process.kill(-child.pid, 'SIGTERM')
  process.once('exit', kill)
  await new Promise((done) => child.on('close', done))
  process.off('exit', kill)
  const [run] = JSON.parse(fs.readFileSync(out, 'utf8')).runs
  const app = { godot: 'race.app', 'godot-vapor': 'race-vapor.app' }[name]
  return { ...run, ...(app && { size: sizeOf(path.join(artifacts, app)) }) }
}

const runs = []
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => process.exit(130))
for (let round = 0; round < Number(values.starts); round++) {
  // Another order in each round: the load of the computer and its heat change slowly.
  for (const name of names.map(
    (_, index) => names[(index + round) % names.length],
  )) {
    const load = os.loadavg()[0]
    let result
    try {
      result = await (rivals[name] ? race(name) : raceBrowser(name))
    } catch (error) {
      result = { errors: [error.message] }
    }
    runs.push({
      load: [load, os.loadavg()[0]],
      ...result,
      name,
      page: 'list',
      round,
    })
    console.error(
      `${name} ${round}: load ${load.toFixed(1)}${result.errors?.length ? `, ERRORS ${result.errors.join('; ')}` : ''}`,
    )
    fs.writeFileSync(
      values.out,
      JSON.stringify({
        about: {
          date: new Date().toISOString(),
          cpu: os.cpus()[0].model,
          os: os.release(),
          options: values,
        },
        runs,
      }),
    )
  }
}
printRivals(runs)
