// Checks every service in an EXPORTED APK on the one connected device or
// emulator and prints a table. A check that did not run is "not run".
//   node scripts/proof-android.mjs <apk> [--only <text>]
//
// The app does what a `vgdemo://run/<screen>/<action>` link says and writes
// `[android-demo] {json}` lines to the log. The sign-in page is served by this
// script through `adb reverse`. The checks that read or replace the app's
// private files need a debug APK. The script uninstalls the demo app.
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { aapt2, adb, adbBytes } from '../../../scripts/utils/adb.mjs'

const APP = 'org.vuegodot.androiddemo'
const PORT = 8099
const SECRETS = 'no_backup/vuegodot_secure'
const [apk, ...flags] = process.argv.slice(2)
if (!apk) throw new Error('Usage: proof-android.mjs <apk> [--only <text>]')
const only = flags[0] === '--only' ? flags[1] : ''

/* ---------------------------------------------------------------- helpers */

const shell = (command) => adb('shell', command)

function reports() {
  return adb('logcat', '-d', '-v', 'raw', '-s', 'godot:V')
    .split('\n')
    .map((line) => /\[android-demo\] (\{.*\})/.exec(line)?.[1])
    .filter(Boolean)
    .map((text) => JSON.parse(text))
}

const clearLog = () => adb('logcat', '-c')

async function waitFor(what, read, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) {
    const value = read()
    if (value) return value
  }
  throw new Error(`no ${what} after ${seconds} s; reports: ${JSON.stringify(reports()).slice(0, 600)}`)
}

const report = (name, matches = () => true) =>
  waitFor(`report "${name}"`, () => {
    const all = reports()
    const failed = all.find((entry) => entry.name === 'failed' && name !== 'failed')
    if (failed) throw new Error(`the app reported ${JSON.stringify(failed)}`)
    return all.find((entry) => entry.name === name && matches(entry))
  })

const link = (url) => shell(`am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${url}'`)
const run = (action) => (clearLog(), link(`vgdemo://run/${action}`))
const pid = () => {
  try {
    return shell(`pidof ${APP}`).trim()
  } catch {
    return ''
  }
}
const front = () => /topResumedActivity=.*?\s(\S+)\/(\S+)/.exec(shell('dumpsys activity activities'))?.[1]
const back = () => shell('input keyevent 4')

function equal(actual, expected, what) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`)
}

/** Stop the app and start it with its icon, or with a link. */
async function restart(url) {
  shell(`am force-stop ${APP}`)
  clearLog()
  if (url) link(url)
  else shell(`am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/com.godot.game.GodotAppLauncher`)
  return report('ready')
}

/* ------------------------------------------------------------ sign-in page */

const size = /(\d+)x(\d+)/.exec(shell('wm size'))
const [width, height] = [Number(size[1]), Number(size[2])]
let pageLoads = 0

const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://localhost:${PORT}`)
  if (!['/sign-in', '/sign-in/auto', '/page'].includes(url.pathname)) {
    response.writeHead(404).end()
    return
  }
  const query = `state=${url.searchParams.get('state')}`
  if (url.pathname === '/sign-in/auto') {
    response.writeHead(302, { location: `vgdemo://auth/done?${query}` }).end()
    return
  }
  pageLoads++
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Demo page</title>
<style>a{display:block;height:45vh;font:32px sans-serif}</style>
<a href="https://app.vuegodot.test/auth/done?${query}">https App Link</a><a href="vgdemo://auth/done?${query}">Custom scheme</a>`)
})

/** Open the page in the app and wait until the browser shows it. */
async function openPage(action = 'browser/sign-in') {
  const loads = pageLoads
  run(action)
  await waitFor('page request', () => pageLoads > loads)
  await waitFor('browser in front', () => front() !== APP)
  await sleep(2500)
}

const tapHttps = () => shell(`input tap ${width / 2} ${Math.round(height * 0.3)}`)
const tapScheme = () => shell(`input tap ${width / 2} ${Math.round(height * 0.72)}`)

/** Close the browser; its first back may only close a tip of the browser. */
async function closePage() {
  for (let attempt = 0; attempt < 4 && front() !== APP; attempt++) {
    back()
    await sleep(1200)
  }
  equal(front(), APP, 'app in front')
}

async function killBehindPage() {
  const before = pid()
  shell(`am kill ${APP}`)
  await waitFor('end of the process', () => pid() === '', 5)
  clearLog()
  return before
}

/* ----------------------------------------------------------------- checks */

const checks = {
  'manifest: no permission but the preset one, links only for the settings': () => {
    const permissions = [...aapt2('dump', 'permissions', apk).matchAll(/uses-permission: name='([^']+)'/g)].map((match) => match[1])
    equal(permissions, ['android.permission.INTERNET'], 'permissions')
    const manifest = aapt2('dump', 'xmltree', '--file', 'AndroidManifest.xml', apk)
    const values = (name) => [...new Set([...manifest.matchAll(new RegExp(`:${name}\\([^)]*\\)="([^"]*)"`, 'g'))].map((match) => match[1]))]
    equal(values('scheme'), ['vgdemo', 'https'], 'schemes')
    equal(values('host'), ['app.vuegodot.test'], 'hosts')
    return `${permissions.join(', ')}; ${values('scheme').join(', ')}`
  },
  'links: the app starts with a link': async () => {
    const { initialUrl } = await restart('vgdemo://hello?x=1')
    equal(initialUrl, 'vgdemo://hello?x=1', 'initial link')
    const installed = await report('installed')
    equal(Object.values(installed.statuses).map((status) => status.state), Array(5).fill('supported'), 'states')
    return `add-on ${installed.version}`
  },
  'links: a link while the app runs': async () => {
    await restart()
    link('vgdemo://later')
    await report('link', (entry) => entry.url === 'vgdemo://later' && entry.via === 'open')
  },
  'links: links during the start all arrive, in order': async () => {
    shell(`am force-stop ${APP}`)
    clearLog()
    link('vgdemo://1')
    link('vgdemo://2')
    link('vgdemo://3')
    await report('link', (entry) => entry.url === 'vgdemo://3')
    equal(reports().filter((entry) => entry.name === 'link').map((entry) => entry.url), ['vgdemo://1', 'vgdemo://2', 'vgdemo://3'], 'links')
    return reports().filter((entry) => entry.name === 'link').map((entry) => `${entry.url} (${entry.via})`).join(', ')
  },
  'browser: return with the custom scheme': async () => {
    await restart()
    await openPage()
    tapScheme()
    const result = await report('sign-in')
    equal([result.via, result.accepted, front()], ['session', true, APP], 'sign-in')
  },
  'browser: return with an https App Link (approved by hand)': async () => {
    shell(`pm set-app-links --package ${APP} 1 app.vuegodot.test`)
    await restart()
    await openPage()
    tapHttps()
    const result = await report('sign-in')
    equal([result.via, result.accepted, result.url.startsWith('https://')], ['session', true, true], 'sign-in')
  },
  'browser: return with a server redirect, without a tap': async () => {
    await restart()
    run('browser/sign-in-auto')
    const result = await report('sign-in')
    equal([result.via, result.accepted], ['session', true], 'sign-in')
  },
  'browser: the user closes the page': async () => {
    await restart()
    await openPage()
    await closePage()
    const result = await report('sign-in')
    equal(result.dismissed, true, 'dismissed')
    await openPage('browser/page')
    await closePage()
    await report('page-closed')
  },
  'browser: process killed behind the page, then the link': async () => {
    const details = []
    for (const tap of [tapScheme, tapHttps]) {
      await restart()
      await openPage()
      const before = await killBehindPage()
      tap()
      const result = await report('sign-in')
      await sleep(1500)
      const signIns = reports().filter((entry) => entry.name === 'sign-in')
      equal([signIns.length, result.accepted, front()], [1, true, APP], 'sign-in')
      if (pid() === before) throw new Error('the process was not new')
      details.push(`${result.url.split(':')[0]}: ${result.via}`)
    }
    return details.join(', ')
  },
  'browser: process killed behind the page, then closed; the old start link does not run again': async () => {
    await restart('vgdemo://run/browser')
    await openPage()
    await killBehindPage()
    await closePage()
    const { initialUrl } = await report('ready')
    await sleep(1000)
    equal([initialUrl, reports().filter((entry) => entry.name === 'link')], [null, []], 'links after the return')
  },
  'storage: a value survives a restart, and removing works': async () => {
    await restart()
    run('storage/write')
    await report('stored')
    await restart()
    run('storage/read')
    equal((await report('read')).value, 'demo-value', 'value')
    run('storage/remove')
    await report('removed')
    run('storage/read')
    equal((await report('read')).value, null, 'value after removing')
    run('storage/time')
    const time = await report('time')
    return `write ${time.writeMs.toFixed(1)} ms, read ${time.readMs.toFixed(1)} ms`
  },
  'storage: files moved to an installation without the key read as key-lost': async () => {
    needsDebugApk()
    await restart()
    run('storage/write')
    await report('stored')
    const files = adbBytes(['exec-out', `run-as ${APP} tar c ${SECRETS}`])
    if (files.includes('demo-value')) throw new Error('the value is readable in the file')
    adb('uninstall', APP)
    adb('install', '-r', apk)
    await restart()
    adbBytes(['shell', `run-as ${APP} tar x`], files)
    run('storage/read')
    const lost = await report('failed')
    equal([lost.action, lost.reason], ['read', 'key-lost'], 'failure')
    run('storage/write')
    await report('stored')
    run('storage/read')
    equal((await report('read')).value, 'demo-value', 'value after writing again')
  },
  'storage: Android backup and restore leaves the secrets out': async () => {
    needsDebugApk()
    await restart()
    run('storage/write')
    await report('stored')
    shell(`run-as ${APP} sh -c 'echo restored > files/backup-marker'`)
    const transport = 'com.android.localtransport/.LocalTransport'
    const previous = /\* (\S+)/.exec(shell('bmgr list transports'))?.[1]
    const enabled = shell('bmgr enabled').includes('currently enabled')
    try {
      shell('bmgr enable true')
      shell(`bmgr transport ${transport}`)
      const backup = shell(`bmgr backupnow ${APP}`)
      if (!backup.includes(`Package ${APP} with result: Success`)) throw new Error(`backup: ${backup.trim()}`)
      adb('uninstall', APP)
      adb('install', '-r', apk)
      shell(`bmgr restore 1 ${APP}`)
      await sleep(3000)
      equal(shell(`run-as ${APP} cat files/backup-marker`).trim(), 'restored', 'marker file')
      equal(shell(`run-as ${APP} sh -c 'ls ${SECRETS} 2>/dev/null; true'`).trim(), '', 'secret files')
      await restart()
      run('storage/read')
      equal((await report('read')).value, null, 'value')
    } finally {
      if (previous) shell(`bmgr transport ${previous}`)
      if (!enabled) shell('bmgr enable false')
    }
  },
  'insets: bars, and the keyboard in every frame': async () => {
    await restart()
    run('insets/read')
    const closed = await report('insets')
    if (!(closed.statusBar > 0 && closed.safeArea.top >= closed.statusBar)) throw new Error(`insets ${JSON.stringify(closed)}`)
    run('insets/keyboard')
    const open = await report('insets', (entry) => entry.keyboard.visible && entry.keyboard.height > 0)
    const { frames } = open
    equal(frames, [...frames].sort((a, b) => a - b), 'rising heights')
    if (frames.length < 5) throw new Error(`only ${frames.length} heights: ${frames}`)
    equal(open.keyboard.height, open.keyboard.targetHeight, 'end height')
    run('insets/keyboard-hide')
    await report('insets', (entry) => !entry.keyboard.visible && entry.keyboard.height === 0)
    return `status bar ${closed.statusBar.toFixed(1)}, navigation bar ${closed.navigationBar.toFixed(1)}, keyboard ${open.keyboard.height.toFixed(1)} in ${frames.length} steps`
  },
  'insets: style and visibility of the bars': async () => {
    await restart()
    const light = () => shell('dumpsys window windows').split(/^ {2}Window #/m)
      .some((window) => window.includes(`${APP}/`) && /apr=.*LIGHT_STATUS_BARS/.test(window))
    run('insets/light')
    await waitFor('dark icons', light, 5)
    run('insets/dark')
    await waitFor('light icons', () => !light(), 5)
    run('insets/hide-bar')
    await report('insets', (entry) => entry.navigationBar === 0)
  },
  'back: dialog, screen, then the app leaves without ending': async () => {
    await restart()
    run('back/dialog')
    await report('dialog')
    back()
    await report('back', (entry) => entry.from === 'dialog')
    back()
    await report('back', (entry) => entry.from === 'back')
    const before = pid()
    back()
    await waitFor('another app in front', () => front() !== APP, 5)
    await sleep(500)
    equal(pid(), before, 'process')
  },
  'back: gesture with progress, and cancelled': async () => {
    await restart()
    run('back/dialog')
    await report('dialog')
    const y = Math.round(height / 2)
    const at = (kind, x) => `input motionevent ${kind} ${x} ${y}`
    // Out and slowly back to the edge: cancelled. A fast move counts as a fling.
    shell([at('DOWN', 2), ...[60, 150, 260, 330, 330, 260, 180, 100, 40, 10, 4].map((x) => at('MOVE', x)), at('UP', 4)].join(';sleep 0.15;'))
    const cancelled = await report('back-cancelled')
    shell(`input swipe 2 ${y} ${Math.round(width / 2)} ${y} 400`)
    const done = await report('back', (entry) => entry.from === 'dialog')
    if (done.steps < 2) throw new Error(`only ${done.steps} progress events`)
    return `${cancelled.steps} progress events cancelled, ${done.steps} completed`
  },
}

class NotRun extends Error {}

function needsDebugApk() {
  if (!shell(`dumpsys package ${APP}`).includes('DEBUGGABLE')) throw new NotRun('needs a debug APK')
}

/* ------------------------------------------------------------------- run */

server.listen(PORT, '127.0.0.1')
adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`)
adb('install', '-r', apk)
let failures = 0
console.log(`| Check | Result | Detail |\n|---|---|---|`)
try {
  for (const [name, check] of Object.entries(checks)) {
    if (!name.includes(only)) continue
    let result = 'pass'
    let detail = ''
    try {
      detail = (await check()) ?? ''
    } catch (error) {
      result = error instanceof NotRun ? 'not run' : 'FAIL'
      if (result === 'FAIL') failures++
      detail = error.message.replace(/\s+/g, ' ').replaceAll('|', '/')
    }
    console.log(`| ${name} | ${result} | ${detail} |`)
  }
} finally {
  server.close()
  server.closeAllConnections()
  adb('reverse', '--remove', `tcp:${PORT}`)
  adb('uninstall', APP)
}
process.exitCode = failures > 0 ? 1 : 0
