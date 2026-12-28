// Changes the sources of three running apps, and checks that each app follows without a restart and without a leak.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME_ADDON=… node scripts/smoke-hot-update.mjs [nodes] [html] [web] [--saves 100]
//
// `web` needs the add-on of @vue-godot/css, from `npm run build:native --workspace=packages/css` or in CSS_ADDON.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { startDevServer } from '../packages/cli/dist/dev/server.js'
import { assertNoDevelopmentCode, assertOfficialGodotExecutable, nodeCommand, repoRoot, resolveGodotCommand, runAsync } from './smoke-utils.mjs'
import { RunningApp } from './utils/hot-update-app.mjs'
import { createApp, ROUTES, saveApp, START } from './utils/hot-update-projects.mjs'

const args = process.argv.slice(2)
const at = args.indexOf('--saves')
const SAVES = at < 0 ? 100 : Number(args.splice(at, 2)[1])
const routes = args.length > 0 ? args : Object.keys(ROUTES)
/** The goal for a save of a component, in milliseconds. */
const LIMIT = 1_000
/** Growth of the app over all saves that is no leak: the console and the caches of Godot. */
const MAY_GROW = { nodes: 0, objects: 20, orphans: 0, memory: 400_000 }

const median = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)]

/** Megabytes of the whole process, where the system tells it. */
function processMemory(pid) {
  if (process.platform === 'win32') return Number.NaN
  return Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf-8' }).stdout) / 1024
}

/** The app that `npm run build` makes knows nothing of the development server and has no connection. */
async function checkBuild(route, directory, godot, state) {
  await runAsync(nodeCommand, [path.join(repoRoot, 'node_modules/vite/bin/vite.js'), 'build', '-c', 'vue/vite.config.ts'], {
    cwd: directory,
    env: { ...process.env, NODE_ENV: undefined },
  })
  assertNoDevelopmentCode(directory)
  const app = new RunningApp(godot, directory)
  try {
    await app.shows([`title ${state.title}`], { timeout: 20_000 })
    saveApp(route, directory, { ...state, title: 'unseen' })
    await app.settle(500)
    await app.shows([`title ${state.title}`])
    if (process.platform !== 'win32') {
      const { stdout } = spawnSync('lsof', ['-a', '-n', '-P', '-i', '-p', String(app.child.pid)], { encoding: 'utf-8' })
      assert.equal(stdout, '', 'the app has a connection')
    }
  } finally {
    await app.stop()
  }
}

const startServer = (cwd) => startDevServer({ cwd, config: 'vue/vite.config.ts' })

/** An app that starts with code that does not work shows why, and opens with the repaired code. */
async function checkBrokenStarts(route, directory, godot) {
  const broken = {
    'does not compile': [{ isBroken: true }, 'App.vue'],
    'throws while it loads': [{ mainCode: "throw new Error('bad main')" }, 'bad main'],
    'throws in _ready': [{ readyCode: "throw new Error('bad ready')" }, 'bad ready'],
  }
  for (const [what, [change, error]] of Object.entries(broken)) {
    saveApp(route, directory, { ...START, ...change })
    // A new one, so there is no older code that works.
    const server = await startServer(directory)
    let app
    try {
      await server.ready
      app = new RunningApp(godot, directory)
      await app.shows([], { error, timeout: 20_000 })
      // Another kind of error on the way must not hide the repair.
      saveApp(route, directory, { ...START, mainCode: "throw new Error('worse')" })
      // For the server this can be the first time that it reads the whole app.
      await app.shows([], { error: 'worse', timeout: 20_000 })
      saveApp(route, directory, START)
      await app.shows(['title one', 'app 0'])
      await app.press('app 0')
      saveApp(route, directory, { ...START, title: 'after it' })
      await app.shows(['title after it', 'app 1'])
    } catch (problem) {
      throw new Error(`${route}: a start with code that ${what}: ${problem.message}`, { cause: problem })
    } finally {
      await app?.stop()
      await server.close()
    }
  }
}

async function checkRoute(route, godot) {
  const { hasStyles, hasRouter } = ROUTES[route]
  const directory = path.join(repoRoot, '.artifacts/hot-update', route)
  createApp(route, directory)
  const log = (message) => console.log(`[hot-update] ${route}: ${message}`)
  const state = { ...START }
  const times = {}
  await checkBrokenStarts(route, directory, godot)
  log('an app that starts with broken code opens with the repaired code')
  saveApp(route, directory, START)
  const server = await startServer(directory)
  let app
  try {
    await server.ready
    assert(!process.getActiveResourcesInfo().includes('TCPServerWrap'), 'the development server must not listen on the network')
    app = new RunningApp(godot, directory)
    let child = 'child'
    /** Saves a change and waits until the app shows it. */
    const save = async (kind, change, texts, options) => {
      Object.assign(state, change)
      const start = Date.now()
      saveApp(route, directory, state)
      await app.shows(texts, options)
      ;(times[kind] ??= []).push(app.shownAt - start)
    }

    await app.shows(['title one', 'app 0', 'child 0'], { timeout: 20_000 })
    if (hasRouter) {
      await app.press('open more')
      child = 'more'
      await app.shows(['more 0'])
    }
    await app.press('app 0')
    await app.press(`${child} 0`)
    await app.shows(['app 1', `${child} 1`])

    await save('template', { title: 'two' }, ['title two', 'app 1', `${child} 1`])
    await save('script', { counterCode: 'count.value = 5' }, ['title two', 'app 1', `${child} 5`])
    log('a component keeps its state after a change of its template or of another component')

    if (hasStyles) {
      const look = (size) => (route === 'web' ? `${size} ${size} ${size}` : String(size))
      assert.equal(await app.ask('look'), look(10))
      state.padding = 24
      saveApp(route, directory, state)
      const end = Date.now() + 5_000
      let now
      while ((now = await app.ask('look')) !== look(24) && Date.now() < end) await app.settle(20)
      assert.equal(now, look(24))
      await app.shows(['title two', 'app 1', `${child} 5`])
      log('new styles show at once, with the state kept')
    }

    await save('error', { title: 'three', isBroken: true }, ['title two', 'app 1', `${child} 5`], { error: 'App.vue' })
    await app.press('app 1')
    await app.shows(['app 2'], { error: 'App.vue' })
    await save('repair', { isBroken: false }, ['title three', 'app 2', `${child} 5`])
    await save('error', { counterCode: "throw new Error('bad setup')" }, ['title three', 'app 2', `${child} 5`], { error: 'bad setup' })
    await save('repair', { counterCode: 'count.value = 6' }, ['title three', 'app 2', `${child} 6`])
    await save('error', { counterCode: 'count.value = (' }, ['title three', 'app 2', `${child} 6`], { error: 'Counter.vue' })
    await save('repair', { counterCode: 'count.value = 6' }, ['title three', 'app 2', `${child} 6`])
    log('after an error the app shows it, goes on, and follows the repaired code')

    await save('reopen', { mainCode: 'export const version = 1' }, ['title three', 'app 0', `${child} 6`])
    await app.press('app 0')
    await save('error', { mainCode: "throw new Error('bad main')" }, ['title three', 'app 0', `${child} 6`], { error: 'bad main' })
    await save('repair', { mainCode: '' }, ['title three', 'app 0', `${child} 6`])
    await save('error', { readyCode: "if (this) throw new Error('bad ready')" }, ['title three', 'app 0', `${child} 6`], { error: 'bad ready' })
    await save('repair', { readyCode: '' }, ['title three', 'app 0', `${child} 6`])
    log(`a change of the root script opens the app again${hasRouter ? ' on the same page' : ''}`)

    // `setInterval` belongs to @vue-godot/browser, which only the apps with a router use.
    const ticks = async () => {
      const from = await app.ask('meta', { key: 'ticks' })
      const start = Date.now()
      await app.settle(500)
      return ((await app.ask('meta', { key: 'ticks' })) - from) / ((Date.now() - start) / 1000)
    }
    const ticksBefore = hasRouter ? await ticks() : 0

    // Three kinds of saves in turn. The first round fills caches that stay.
    const counts = []
    for (let i = 0; i < SAVES; i++) {
      if (i % 3 === 0) await save('template', { title: `t${i}` }, [`title t${i}`, `${child} ${i < 3 ? 6 : 100 + i - 2}`])
      if (i % 3 === 1) await save('script', { counterCode: `count.value = ${100 + i}` }, [`title t${i - 1}`, `${child} ${100 + i}`])
      if (i % 3 === 2) await save('reopen', { appCode: `count.value = ${i}`, mainCode: `export const version = ${i}` }, [`app ${i}`, `${child} ${99 + i}`])
      if (i % 3 === 2 && (i === 17 || i >= SAVES - 3)) {
        await app.settle(200)
        counts.push({ ...(await app.ask('count')), process: processMemory(app.child.pid) })
      }
    }
    console.table(counts)
    if (counts.length > 1) {
      for (const [name, most] of Object.entries(MAY_GROW)) {
        const growth = counts.at(-1)[name] - counts[0][name]
        assert(growth <= most, `${name} grew by ${growth} in ${SAVES} saves`)
      }
    }
    if (hasRouter) {
      const ticksNow = await ticks()
      assert(ticksBefore > 10 && ticksNow < ticksBefore * 1.3, `a timer of old code goes on: ${ticksBefore} and now ${ticksNow} ticks in a second`)
    }
    log(`${SAVES} more saves left nothing behind`)
    for (const [kind, list] of Object.entries(times)) log(`${kind}: ${median(list)} ms from the save to the screen, at most ${Math.max(...list)} (${list.length} saves)`)
    assert(median(times.template) < LIMIT && median(times.script) < LIMIT, `a save must show within ${LIMIT} ms`)
  } catch (error) {
    if (app) console.error(app.output.slice(-6000))
    throw new Error(`${route}: ${error.message}`, { cause: error })
  } finally {
    await app?.stop()
    await server.close()
  }
  await checkBuild(route, directory, godot, state)
  log('a build has nothing of this and no connection')
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 })
}

const godot = resolveGodotCommand()
if (!godot) throw new Error('Set GODOT_BIN')
assertOfficialGodotExecutable(godot)
for (const route of routes) if (!ROUTES[route]) throw new Error(`There is no ${route}. Choose from ${Object.keys(ROUTES).join(', ')}`)
// Each app has a process of its own and mostly waits.
const results = await Promise.allSettled(routes.map((route) => checkRoute(route, godot)))
const errors = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason)
if (errors.length > 0) throw new AggregateError(errors, errors.map(({ message }) => message).join('\n'))
console.log('[hot-update] passed')
