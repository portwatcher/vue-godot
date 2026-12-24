// Checks every service in an EXPORTED APK on an emulator and prints a table. A
// check that did not run is "not run".
//   node scripts/proof-android.mjs <apk> [--serial <id>] [--only <text>] [--repeat <n>] [--grpc <port>] [--shots <folder>]
//
// With --grpc, the port of an emulator that was started with `-grpc <port>`, it
// plays a tone into the emulator's microphone and checks that the app hears it.
//
// The app does what a `vgdemo://run/<screen>/<action>` link says and writes
// `[android-demo] {json}` lines to the log. The sign-in page is served by this
// script through `adb reverse`. The checks that read or replace the app's
// private files need a debug APK. Without --serial it uses ANDROID_SERIAL or the
// only device that is connected. It refuses a real device, because it changes
// settings, reads the whole log and uninstalls the demo app: use the screen
// "Test on a phone" of the app there.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { aapt2, adb, adbBytes, isEmulator, selectDevice } from '../../../scripts/utils/adb.mjs'
import { playTone } from './emulator-tone.mjs'

const APP = 'org.vuegodot.androiddemo'
const PORT = 8099
const PICK = 'vuegodot-pick.txt'
const PHOTO = 'vuegodot-photo.png'
const OLD = 'vuegodot-demo-old.txt'
const SECRETS = 'no_backup/vuegodot_secure'
/** Start of the code after `#`; the app must get it and nobody may log it. */
const SECRET = 'demo-secret-'
const { positionals: [apk], values: { grpc, only, repeat, serial, shots } } = parseArgs({
  allowPositionals: true,
  options: { grpc: { type: 'string' }, only: { type: 'string', default: '' }, repeat: { type: 'string', default: '1' }, serial: { type: 'string' }, shots: { type: 'string' } },
})
if (!apk) throw new Error('Usage: proof-android.mjs <apk> [--serial <id>] [--only <text>] [--repeat <n>] [--grpc <port>] [--shots <folder>]')
selectDevice(serial)
if (!isEmulator()) throw new Error('This script is only for an emulator; on a phone open "Test on a phone" in the app')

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
  throw new TimeoutError(`no ${what} after ${seconds} s; reports: ${JSON.stringify(reports()).slice(0, 600)}`, read, seconds)
}

class TimeoutError extends Error {
  constructor(message, read, seconds) {
    super(message)
    this.read = read
    this.seconds = seconds
  }

  /** The check has failed; this tells a slow device from an answer that never comes. */
  async late(more = 60) {
    const start = Date.now()
    for (; Date.now() < start + more * 1000; await sleep(150)) {
      if (this.read()) return `it came ${Math.round((Date.now() - start) / 1000)} s after the limit`
    }
    return `it did not come in ${more} s more either`
  }
}

const report = (name, matches = () => true, seconds = 20) =>
  waitFor(`report "${name}"`, () => {
    const all = reports()
    const failed = all.find((entry) => entry.name === 'failed' && name !== 'failed')
    if (failed) throw new Error(`the app reported ${JSON.stringify(failed)}`)
    return all.find((entry) => entry.name === name && matches(entry))
  }, seconds)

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

/** The visible elements of the system's screens. */
function elements() {
  let xml
  try {
    // uiautomator can report success without a file while the screen changes.
    xml = shell('rm -f /sdcard/vuegodot-proof.xml; uiautomator dump /sdcard/vuegodot-proof.xml >/dev/null 2>&1; cat /sdcard/vuegodot-proof.xml')
  } catch {
    return []
  }
  return [...xml.matchAll(/<node ([^>]*)>/g)].map(([, text]) => {
    const value = (name) => new RegExp(` ${name}="([^"]*)"`).exec(` ${text}`)?.[1] ?? ''
    const [left, top, right, bottom] = value('bounds').match(/\d+/g).map(Number)
    return { text: value('text'), label: value('content-desc'), id: value('resource-id'), x: (left + right) >> 1, y: (top + bottom) >> 1 }
  })
}

const element = (pattern, seconds = 20) =>
  waitFor(`element ${pattern}`, () => elements().find(({ text, label, id }) => [text, label, id].some((value) => pattern.test(value))), seconds)

async function tapElement(pattern, seconds) {
  const { x, y } = await element(pattern, seconds)
  shell(`input tap ${x} ${y}`)
}

/** The state of a new installation: Android may ask. */
function forgetPermission(name) {
  shell(`pm revoke ${APP} android.permission.${name}`)
  shell(`pm clear-permission-flags ${APP} android.permission.${name} user-set user-fixed`)
}

const allow = (name) => shell(`pm grant ${APP} android.permission.${name}`)
/** The demo's host has no assetlinks.json, so the test approves it. */
const approveHttpsLinks = () => shell(`pm set-app-links --package ${APP} 1 app.vuegodot.test`)
const failed = (reason) => report('failed', (entry) => entry.reason === reason)

/** Stop the app and start it with its icon, or with a link. */
async function restart(url) {
  shell(`am force-stop ${APP}`)
  clearLog()
  if (url) link(url)
  else shell(`am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/com.godot.game.GodotAppLauncher`)
  // The first start of an installation compiles shaders. That takes many
  // seconds on an emulator when the computer is busy.
  return report('ready', undefined, 90)
}

/* ------------------------------------------------------------ sign-in page */

const size = /(\d+)x(\d+)/.exec(shell('wm size'))
const [width, height] = [Number(size[1]), Number(size[2])]
let pageLoads = 0

const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://localhost:${PORT}`)
  if (!['/sign-in', '/sign-in/auto', '/sign-in/timer', '/page'].includes(url.pathname)) {
    response.writeHead(404).end()
    return
  }
  const state = url.searchParams.get('state')
  const query = `state=${state}#code=${SECRET}${state}`
  if (url.pathname === '/sign-in/auto') {
    response.writeHead(302, { location: `vgdemo://auth/done?${query}` }).end()
    return
  }
  if (url.pathname === '/sign-in/timer') {
    response.setHeader('content-type', 'text/html')
    response.end(`<!doctype html><title>Demo page</title><script>setTimeout(() => { location.href = 'vgdemo://auth/done?${query}' }, 1500)</script>`)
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

/** The answers of Android other than "verified"; see tapHttps(). */
const lostApprovals = []
/**
 * Some seconds after the installation Android's own check of the host ends. It
 * fails for this host and takes the approval back; the browser then opens the
 * link itself. So approve again right before the tap.
 */
const tapHttps = () => {
  const state = /app\.vuegodot\.test: (\S+)/.exec(shell(`pm get-app-links ${APP}`))?.[1]
  if (state !== 'verified') lostApprovals.push(state)
  approveHttpsLinks()
  shell(`input tap ${width / 2} ${Math.round(height * 0.3)}`)
}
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
  // Android refuses it for a moment after the app left the screen.
  await waitFor('end of the process', () => (shell(`am kill ${APP}`), pid() === ''))
  clearLog()
  return before
}

/** Does the app hold a camera? The rest of the dump names old clients too. */
function cameraUser() {
  const active = /Active Camera Clients:([\s\S]*?)Allowed user IDs/.exec(shell('dumpsys media.camera'))
  if (!active) throw new Error('dumpsys media.camera has no list of clients')
  return active[1].includes(APP)
}
/** Megabytes of the process. */
const memory = () => Math.round(Number(/TOTAL PSS:\s+(\d+)/.exec(shell(`dumpsys meminfo ${APP}`))[1]) / 1024)
/** With --shots a picture of the screen, to look at. */
function picture(name) {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  fs.writeFileSync(path.join(shots, `${name}.png`), adbBytes(['exec-out', 'screencap', '-p']))
}

/* ----------------------------------------------------------------- checks */

const checks = {
  'manifest: a permission for each service that is on, links only for the settings': () => {
    const permissions = permissionsOf(apk)
    equal(permissions, ['ACCESS_NETWORK_STATE', 'CAMERA', 'INTERNET', 'POST_NOTIFICATIONS', 'RECORD_AUDIO'], 'permissions')
    const manifest = aapt2('dump', 'xmltree', '--file', 'AndroidManifest.xml', apk)
    const values = (name) => [...new Set([...manifest.matchAll(new RegExp(`:${name}\\([^)]*\\)="([^"]*)"`, 'g'))].map((match) => match[1]))]
    const features = [...aapt2('dump', 'badging', apk).matchAll(/^\s*uses-feature(-not-required)?: name='([^']+)'/gm)]
    const optional = features.filter(([, not]) => not).map(([, , name]) => name)
    equal(features.filter(([, not, name]) => !not && /camera|microphone/.test(name)).map(([, , name]) => name), [], 'required hardware')
    equal(['camera', 'camera.autofocus', 'microphone'].filter((name) => !optional.includes(`android.hardware.${name}`)), [], 'hardware that is not optional')
    equal(values('scheme'), ['vgdemo', 'https'], 'schemes')
    equal(values('host'), ['app.vuegodot.test'], 'hosts')
    return `${permissions.join(', ')}; ${values('scheme').join(', ')}; optional: ${optional.join(', ')}`
  },
  'manifest: no permission but the preset one when the services are off': () => {
    const plain = path.join(path.dirname(apk), 'android-demo-plain.apk')
    if (!fs.existsSync(plain)) throw new NotRun('needs `export-android.mjs plain`')
    equal(permissionsOf(plain), ['INTERNET'], 'permissions')
  },
  'links: the app starts with a link': async () => {
    const { initialUrl } = await restart('vgdemo://hello?x=1')
    equal(initialUrl, 'vgdemo://hello?x=1', 'initial link')
    const installed = await report('installed')
    equal(installed.states.length, 17, 'services')
    equal(installed.states.filter((state) => !state.endsWith(' supported')), ['microphone-capture permission-denied', 'notifications permission-denied'], 'states before the user allowed anything')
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
    equal([result.via, result.accepted, result.code, front()], ['session', true, true, APP], 'sign-in')
    return noSecretInLog()
  },
  'browser: return with an https App Link (approved by hand)': async () => {
    approveHttpsLinks()
    await restart()
    await openPage()
    tapHttps()
    const result = await report('sign-in')
    equal([result.via, result.accepted, result.code, result.scheme], ['session', true, true, 'https'], 'sign-in')
    return noSecretInLog()
  },
  'browser: return with a server redirect, without a tap': async () => {
    await restart()
    run('browser/sign-in-auto')
    const result = await report('sign-in')
    equal([result.via, result.accepted, result.code], ['session', true, true], 'sign-in')
    return noSecretInLog()
  },
  'browser: return by a script of the page, without a tap': async () => {
    await restart()
    run('browser/sign-in-timer')
    const result = await report('sign-in')
    equal([result.via, result.accepted, result.code], ['session', true, true], 'sign-in')
    return noSecretInLog()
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
  'browser: the user leaves while the page opens': async () => {
    await restart()
    clearLog()
    // A browser that has to start leaves time to go.
    shell('am force-stop com.android.chrome')
    shell(`am start -a android.intent.action.VIEW -d vgdemo://run/browser/sign-in; input keyevent 3`)
    await sleep(3000)
    const opened = front() !== APP && pageLoads
    link('vgdemo://back')
    await sleep(4000)
    await closePage()
    equal((await report('sign-in')).dismissed, true, 'dismissed')
    // The next page opens.
    await openPage('browser/page')
    await closePage()
    await report('page-closed')
    return `${pageLoads - opened} page loads after the return`
  },
  'browser: process killed behind the page, then the link': async () => {
    approveHttpsLinks()
    const details = []
    for (const tap of [tapScheme, tapHttps]) {
      await restart()
      await openPage()
      const before = await killBehindPage()
      tap()
      const result = await report('sign-in')
      await sleep(1500)
      const signIns = reports().filter((entry) => entry.name === 'sign-in')
      equal([signIns.length, result.accepted, result.code, front()], [1, true, true, APP], 'sign-in')
      if (pid() === before) throw new Error('the process was not new')
      details.push(`${result.scheme}: ${result.via}, ${noSecretInLog()}`)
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
  'files: pick, the size limit, and close': async () => {
    shell(`echo -n 'demo file' > /sdcard/Download/${PICK}`)
    shell('content call --uri content://media --method scan_volume --arg external_primary')
    await restart()
    run('files/pick')
    await tapElement(new RegExp(`^${PICK}$`))
    equal((await report('picked')).files, [{ name: PICK, type: 'text/plain', size: 9, read: 9 }], 'files')
    run('files/pick-small')
    await tapElement(new RegExp(`^${PICK}$`))
    await failed('too-large')
    run('files/pick')
    await element(new RegExp(`^${PICK}$`))
    await closePage()
    equal((await report('picked')).files, [], 'files after closing')
  },
  'files: pick a picture': async () => {
    shell(`screencap -p /sdcard/Pictures/${PHOTO}`)
    shell('content call --uri content://media --method scan_volume --arg external_primary')
    await restart()
    run('files/photo')
    await tapElement(/^(Photo|Media item) taken/)
    const { files } = await report('picked')
    equal([files.length, files[0].type, files[0].size === files[0].read && files[0].size > 1000], [1, 'image/png', true], 'picture')
    return `${files[0].size} bytes`
  },
  'files: save to Downloads, and save as': async () => {
    await restart()
    run('files/save')
    const { location } = await report('saved')
    equal(shell(`cat '/sdcard/${location}'`), 'Saved by the Android demo\n', 'content')
    run('files/save-as')
    await tapElement(/^SAVE$/i)
    const second = await report('saved')
    equal(second.saved, true, 'saved')
    // Over a larger file: nothing of the old content may stay.
    shell(`head -c 5000 /dev/zero | tr '\\0' x > /sdcard/Download/${OLD}`)
    shell('content call --uri content://media --method scan_volume --arg external_primary')
    run('files/save-as')
    await tapElement(new RegExp(`^${OLD}$`))
    await tapElement(/^SAVE$/i)
    await tapElement(/^OK$/i)
    equal((await report('saved')).saved, true, 'saved over a file')
    equal(shell(`cat /sdcard/Download/${OLD}`), 'Saved by the Android demo\n', 'content after saving over a file')
    run('files/save-as')
    await element(/^SAVE$/i)
    await closePage()
    equal((await report('saved')).saved, false, 'saved after closing')
    return `${location}, ${second.location}`
  },
  'files: a second file keeps the extension, no unregistered type': async () => {
    const names = ['vuegodot-demo-model.vrm', 'vuegodot-demo-model (1).vrm']
    await restart()
    run('files/save-model')
    equal((await report('saved-twice')).locations, names.map((name) => `Download/${name}`), 'locations')
    run('files/pick-model')
    await tapElement(/^vuegodot-demo-model\.vrm$/)
    equal((await report('picked')).files.map(({ name, type }) => [name, type]), [[names[0], '']], 'picked file')
  },
  'share: a text and a file': async () => {
    await restart()
    for (const [action, shown] of [['share', /Hello from the demo/], ['share-file', /card\.txt/]]) {
      run(`files/${action}`)
      await element(shown)
      await closePage()
      await report('shared')
    }
  },
  'permissions: asked on use, refused, refused for good, allowed': async () => {
    forgetPermission('RECORD_AUDIO')
    await restart()
    run('audio/query')
    equal((await report('permission')).state, 'prompt', 'state before')
    run('audio/record')
    await failed('permission-denied')
    const states = []
    for (const button of [/permission_deny_button/, /permission_deny_and_dont_ask_again_button/]) {
      run('audio/permission')
      await tapElement(button)
      states.push((await report('permission')).state)
    }
    run('audio/permission')
    states.push((await report('permission')).state)
    equal(states, ['prompt', 'denied', 'denied'], 'refused')
    // Android does not say that the user chose "ask every time".
    run('notifications/settings')
    await tapElement(/^Permissions$/)
    await tapElement(/^Microphone$/)
    await tapElement(/^Ask every time$/)
    link('vgdemo://back')
    await waitFor('app in front', () => front() === APP)
    run('audio/query')
    equal((await report('permission')).state, 'prompt', 'state after the settings')
    run('audio/permission')
    await tapElement(/permission_allow_one_time_button/)
    equal((await report('permission')).state, 'granted', 'allowed once')
    forgetPermission('RECORD_AUDIO')
    await restart()
    run('audio/permission')
    await tapElement(/permission_allow_foreground_only_button/)
    equal((await report('permission')).state, 'granted', 'allowed')
    // Godot starts its own microphone when its activity gets the answer, and warns because this project does not use it.
    await sleep(1000)
    equal(adb('logcat', '-d', '-v', 'raw', '-s', 'godot:V').includes('audio/driver/enable_input'), false, "Godot's own microphone was started")
  },
  'microphone: blocks of 20 ms': async () => {
    allow('RECORD_AUDIO')
    await restart()
    run('audio/record')
    const started = await report('recording')
    const result = await report('recorded')
    equal([result.count, result.frames, result.samples, result.dropped], [50, 16000, 320, 0], 'one second')
    return `1 s of sound in ${result.ms} ms; echo cancellation ${started.echoCancellation}, noise suppression ${started.noiseSuppression}`
  },
  'microphone: ends when the user leaves the app': async () => {
    allow('RECORD_AUDIO')
    const details = []
    for (const [action, reason, seconds] of [['record-on', 'inactive', 3], ['record-keep', 'background', 12]]) {
      await restart()
      run(`audio/${action}`)
      await report('recording')
      await sleep(500)
      shell('input keyevent 3')
      const left = Date.now()
      await waitFor('end of the recording', () => /rec (stop|release)/.test(lastRecord()), seconds)
      details.push(`${reason} within ${Date.now() - left} ms`)
      await waitFor('another app in front', () => front() !== APP)
      link('vgdemo://back')
      equal((await report('capture-ended')).reason, reason, 'reason')
    }
    return details.join(', ')
  },
  'getUserMedia: asks, a Godot object gets the sound, ends when the user leaves': async () => {
    forgetPermission('RECORD_AUDIO')
    await restart()
    run('audio/stream')
    await tapElement(/permission_deny_button/)
    equal((await report('stream-refused')).error, 'NotAllowedError', 'refused')
    run('audio/stream')
    await tapElement(/permission_allow_foreground_only_button/)
    const { sampleRate, channelCount } = await report('stream')
    equal([sampleRate, channelCount], [16000, 1], 'settings')
    // Bytes that a Godot object got, blocks and levels that JavaScript got in one second.
    const { bytes, blocks, levels } = await report('stream-sound')
    if (bytes < 16000 || bytes > 36000 || blocks < 25 || levels < 10) throw new Error(`${bytes} bytes, ${blocks} blocks, ${levels} levels`)
    clearLog()
    run('audio/stop')
    await waitFor('microphone given back', () => /rec (stop|release)/.test(lastRecord()), 5)

    let sound = 'the level was not checked: needs --grpc'
    run('audio/stream-long')
    await report('stream')
    // Only now: the emulator crashes when it gets sound while no app records.
    const tone = grpc && playTone(grpc)
    const { rms, peak, objectPeak } = await report('stream-sound')
    tone?.stop()
    if (tone) {
      if (rms < 0.05 || objectPeak < 0.1) throw new Error(`tone: rms ${rms}, peak ${peak}, peak in the Godot object ${objectPeak}`)
      sound = `tone with rms ${rms.toFixed(2)}, peak ${peak.toFixed(2)}, in the Godot object ${objectPeak.toFixed(2)}`
    }
    shell('input keyevent 3')
    await sleep(1500)
    link('vgdemo://back')
    equal((await report('stream-ended')).active, false, 'active')
    return `${bytes} bytes, ${blocks} blocks, ${levels} levels in 1 s; ${sound}`
  },
  'camera: asks, a refusal says whether it can ask again': async () => {
    forgetPermission('CAMERA')
    await restart()
    for (const canAskAgain of [true, false]) {
      run('camera/environment')
      await tapElement(/permission_deny.*_button/)
      const { reason, canAskAgain: again } = await report('camera-refused')
      equal([reason, again], ['refused', canAskAgain], 'refusal')
    }
    forgetPermission('CAMERA')
    await restart()
    run('camera/environment')
    await tapElement(/permission_allow_foreground_only_button/)
    await report('camera')
  },
  'camera: first picture, frames, JPEG, both directions': async () => {
    allow('CAMERA')
    await restart()
    const details = []
    for (const facing of ['environment', 'user']) {
      run(`camera/check-${facing}`)
      const camera = await report('camera')
      equal([camera.facing, camera.hasOtherFacing, camera.height > camera.width], [facing, true, true], 'camera')
      const { fps, changes, greyMs } = await report('camera-measured')
      const jpeg = await report('camera-jpeg')
      equal([jpeg.width, jpeg.height, jpeg.width <= 360, jpeg.height <= 640, jpeg.height > jpeg.width], [...jpeg.wanted, true, true, true], 'JPEG')
      await report('camera-checked')
      picture(`camera-${facing}`)
      if (changes < 5) throw new Error(`${facing}: only ${changes} new pictures a second`)
      details.push(`${facing}: ${camera.width} x ${camera.height}, first picture ${camera.ms} ms, app ${fps} fps, ${changes} pictures/s, grey ${greyMs} ms, JPEG ${jpeg.width} x ${jpeg.height} ${jpeg.ms} ms ${jpeg.bytes} bytes`)
    }
    return details.join('; ')
  },
  'camera: turns with the phone': async () => {
    allow('CAMERA')
    await restart()
    const sizes = []
    for (const facing of ['environment', 'user']) {
      run(`camera/turn-${facing}`)
      let size = await report('camera')
      for (let turn = 1; turn <= 4; turn++) {
        // Turns the virtual phone with its sensors, so the scene of the back camera turns too.
        adb('emu', 'rotate')
        await sleep(4000)
        size = reports().findLast((entry) => entry.name === 'camera-size') ?? size
        picture(`camera-${facing}-turn-${turn}`)
        const rotation = /mCurrentRotation=(\w+)/.exec(shell('dumpsys window displays'))?.[1]
        sizes.push(`${facing} ${rotation} ${size.width} x ${size.height}`)
        const wide = /_(90|270)$/.test(rotation)
        equal([wide, size.width > size.height], [turn % 2 === 1, turn % 2 === 1], `${facing}, turn ${turn}: screen and picture are wide`)
      }
      equal(cameraUser(), true, 'the camera is still open')
    }
    // A script cannot see whether the picture is upright.
    return `${sizes.join(', ')}; look at the pictures of --shots`
  },
  'camera: closes when the user leaves, and opens again': async () => {
    allow('CAMERA')
    await restart()
    run('camera/environment')
    await report('camera')
    equal(cameraUser(), true, 'camera in use')
    shell('input keyevent 3')
    const start = Date.now()
    await waitFor('the end of the camera', () => !cameraUser(), 5)
    const ms = Date.now() - start
    link('vgdemo://back')
    equal((await report('camera-ended')).reason, 'background', 'reason')
    run('camera/environment')
    await report('camera')
    run('camera/stop')
    await waitFor('the camera given back', () => !cameraUser(), 5)
    return `closed within ${ms} ms`
  },
  'camera: memory before, with and after many cameras': async () => {
    allow('CAMERA')
    await restart()
    const before = memory()
    run('camera/environment')
    await report('camera')
    await sleep(3000)
    const during = memory()
    const later = []
    for (let turn = 1; turn <= 60; turn++) {
      run(`camera/${turn % 2 ? 'user' : 'environment'}`)
      await report('camera')
      if (turn % 20 === 0) {
        await sleep(2000)
        later.push(memory())
      }
    }
    run('camera/stop')
    await sleep(3000)
    return `${before} MB, ${during} MB with a camera, ${later.join(' / ')} MB after 20 / 40 / 60 more, ${memory()} MB after the stop`
  },
  'audio: a phone call takes the focus and gives it back': async () => {
    await restart()
    run('audio/focus')
    equal((await report('focus')).state, 'gained', 'focus')
    clearLog()
    adb('emu', 'gsm', 'call', '5551234')
    try {
      await report('focus', (entry) => entry.state === 'paused')
    } finally {
      adb('emu', 'gsm', 'cancel', '5551234')
    }
    await report('focus', (entry) => entry.state === 'gained')
    run('audio/route')
    return `output ${(await report('route')).output}`
  },
  'system: languages, dark mode, keep the screen on': async () => {
    shell(`cmd locale set-app-locales ${APP} --locales zh-Hans-CN,en-US`)
    shell('cmd uimode night no')
    try {
      await restart()
      run('device/system')
      const system = await report('system')
      equal([system.locales.slice(0, 2), system.scheme], [['zh-Hans-CN', 'en-US'], 'light'], 'system')
      shell('cmd uimode night yes')
      await report('scheme', (entry) => entry.scheme === 'dark')
      const kept = () => shell('dumpsys window windows').split(/^ {2}Window #/m)
        .some((window) => window.includes(`${APP}/`) && window.includes('KEEP_SCREEN_ON'))
      run('device/keep-on')
      await waitFor('flag to keep the screen on', kept, 5)
      run('device/keep-off')
      await waitFor('end of the flag', () => !kept(), 5)
    } finally {
      shell('cmd uimode night no')
      shell(`cmd locale set-app-locales ${APP} --locales ''`)
    }
  },
  'system: background and back': async () => {
    await restart()
    run('device')
    await report('link')
    shell('input keyevent 3')
    await waitFor('another app in front', () => front() !== APP)
    await sleep(4000)
    link('vgdemo://run/device')
    await waitFor('app state "active"', () => reports().filter((entry) => entry.name === 'app-state').at(-1)?.state === 'active')
    const states = reports().filter((entry) => entry.name === 'app-state')
    const away = states.find((entry) => entry.state === 'background')
    if (!away) throw new Error(`no background: ${JSON.stringify(states)}`)
    const ms = states.at(-1).at - away.at
    if (ms < 1500) throw new Error(`only ${ms} ms between the states`)
    return `${states.map((entry) => entry.state).join(', ')}; ${ms} ms away`
  },
  'network: off and on again': async () => {
    await restart()
    run('device/network')
    const before = await report('network')
    equal(before.online, true, 'online')
    clearLog()
    shell('cmd connectivity airplane-mode enable')
    try {
      await report('network', (entry) => !entry.online && entry.type === 'none')
      equal((await report('browser-network')).onLine, false, 'navigator.onLine')
    } finally {
      shell('cmd connectivity airplane-mode disable')
    }
    const after = await report('network', (entry) => entry.online)
    equal((await report('browser-network', ({ type }) => type === 'online')).onLine, true, 'navigator.onLine again')
    return `${before.type}, none, ${after.type}`
  },
  'sensors: values, and none after stop': async () => {
    await restart()
    run('device/sensors')
    equal(await report('sensors').then(({ gyroscope, rotation }) => [gyroscope, rotation]), [true, true], 'sensors')
    adb('emu', 'sensor', 'set', 'gyroscope', '0.5:0:0')
    try {
      await sleep(500)
      run('device/read-sensors')
      const { gyroscope, rotation, orientation } = await report('values')
      const length = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w)
      if (Math.abs(gyroscope.x - 0.5) > 0.01 || Math.abs(length - 1) > 0.01) throw new Error(JSON.stringify({ gyroscope, rotation }))
      run('device/stop-sensors')
      await sleep(300)
      run('device/read-sensors')
      equal((await report('values')).gyroscope.timestamp, 0, 'time after stop')
      return `beta ${orientation.beta.toFixed(1)}°`
    } finally {
      adb('emu', 'sensor', 'set', 'gyroscope', '0:0:0')
    }
  },
  'haptics: the calls are accepted': async () => {
    await restart()
    run('device/haptics')
    const { results } = await report('haptics')
    return `returned ${results.join(', ')}; the feel needs a phone`
  },
  'notifications: permission, show, tap, remove': async () => {
    forgetPermission('POST_NOTIFICATIONS')
    await restart()
    run('notifications/show')
    await failed('permission-denied')
    run('notifications/permission')
    await tapElement(/permission_allow_button/)
    equal((await report('permission')).state, 'granted', 'permission')
    run('notifications/show')
    await report('notified')
    await waitFor('notification', isNotified, 5)
    run('notifications/cancel')
    await report('cancelled')
    await waitFor('removal', () => !isNotified(), 5)

    // Another app cannot pass for the notification.
    clearLog()
    shell(`am start -a android.intent.action.VIEW -d vgdemo://chat/7 --es org.vuegodot.android.notification notification`)
    equal((await report('link')).source, 'link', 'source of a foreign link')

    const details = []
    for (const kill of [false, true]) {
      run('notifications/show')
      await report('notified')
      shell('input keyevent 3')
      await waitFor('another app in front', () => front() !== APP)
      if (kill) await killBehindPage()
      clearLog()
      shell('cmd statusbar expand-notifications')
      await tapElement(/^Demo message$/)
      const opened = await report('link')
      equal([opened.url, front()], ['vgdemo://chat/7#last', APP], 'link')
      details.push(`${kill ? 'cold' : 'warm'}: ${opened.via}, ${opened.source}`)
    }
    return details.join('; ')
  },
  'phone test: the guided steps that an emulator can do': async () => {
    allow('RECORD_AUDIO')
    allow('POST_NOTIFICATIONS')
    const home = async () => {
      shell('input keyevent 3')
      await waitFor('another app in front', () => front() !== APP)
      await sleep(2500)
      link('vgdemo://back')
    }
    const actions = {
      device: null,
      storage: null,
      save: null,
      pick: () => tapElement(/^vuegodot-demo( \(\d+\))?\.txt$/),
      'save-as': () => tapElement(/^SAVE$/i),
      'microphone-background': home,
      'focus-call': async () => {
        adb('emu', 'gsm', 'call', '5551234')
        await sleep(4000)
        adb('emu', 'gsm', 'cancel', '5551234')
      },
      notification: async () => {
        shell('cmd statusbar expand-notifications')
        await tapElement(/^Demo message$/)
      },
      scheme: async () => {
        shell('cmd uimode night yes')
        await sleep(2000)
        shell('cmd uimode night no')
      },
      'app-state': home,
      back,
      bars: null,
    }
    shell('cmd uimode night no')
    await restart()
    run('phone/again')
    for (const [step, act] of Object.entries(actions)) {
      run(`phone/step-${step}`)
      await sleep(1500)
      await act?.()
      if (step === 'bars') {
        await sleep(12000)
        link('vgdemo://run/phone/yes')
      }
      const { verdict, data } = await report('phone-test', (entry) => entry.step === step)
      if (verdict !== 'pass') throw new Error(`${step}: ${verdict} ${JSON.stringify(data)}`)
    }
    return `${Object.keys(actions).length} steps`
  },
}

function permissionsOf(file) {
  return [...aapt2('dump', 'permissions', file).matchAll(/uses-permission: name='([^']+)'/g)]
    .map((match) => match[1].replace('android.permission.', '')).sort()
}

/**
 * The app must not log the code of a return link. Android 16 writes the whole
 * https link into its own window manager log, which no app can prevent or read:
 * that is a detail of the result, not a failure.
 */
function noSecretInLog() {
  const lines = adb('logcat', '-d').split('\n').filter((line) => line.includes(SECRET))
  const others = lines.filter((line) => !/ V WindowManager(Shell)?: /.test(line))
  if (others.length > 0) throw new Error(`${others.length} log lines hold the code, the first is from ${others[0].slice(19, 60)}`)
  return lines.length > 0 ? 'Android\'s window manager log holds the link' : 'no log holds the code'
}

const isNotified = () => new RegExp(`NotificationRecord\\(.*pkg=${APP}`).test(shell('dumpsys notification'))

/** The last entry of the app in Android's own list of the starts and stops of the microphone. */
const lastRecord = () => shell('dumpsys audio').split('\n')
  .filter((line) => /\brec (start|update|stop|release)\b/.test(line) && line.includes(`pack:${APP}`)).at(-1) ?? ''

class NotRun extends Error {}

function needsDebugApk() {
  if (!shell(`dumpsys package ${APP}`).includes('DEBUGGABLE')) throw new NotRun('needs a debug APK')
}

/* ------------------------------------------------------------------- run */

server.listen(PORT, '127.0.0.1')
adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`)
adb('install', '-r', apk)
// A new Chrome shows its welcome screens instead of the page.
const CHROME_FLAGS = '/data/local/tmp/chrome-command-line'
shell(`echo '_ --disable-fre --no-first-run --no-default-browser-check' > ${CHROME_FLAGS}`)
shell('am set-debug-app --persistent com.android.chrome')
shell('am force-stop com.android.chrome')
// The add-on's messages for finding faults; they never hold a link.
shell('setprop log.tag.VueGodotAndroid DEBUG')
let failures = 0
console.log(`| Check | Result | Detail |\n|---|---|---|`)

async function runCheck(check) {
  try {
    return { result: 'pass', detail: (await check()) ?? '' }
  } catch (error) {
    if (error instanceof NotRun) return { result: 'not run', detail: error.message }
    failures++
    // The whole log of the device, to look into the failure.
    fs.writeFileSync(path.join(path.dirname(apk), `proof-failure-${path.basename(apk, '.apk')}-${failures}.log`), adb('logcat', '-d'))
    const messages = adb('logcat', '-d', '-v', 'raw', '-s', 'VueGodotAndroid:D').split('\n').slice(-12).join('; ')
    const late = error instanceof TimeoutError ? `; ${await error.late().catch((reason) => `then: ${reason.message}`)}` : ''
    return { result: 'FAIL', detail: `${error.message.slice(0, 200)}${late} [add-on: ${messages}]` }
  }
}

try {
  for (const [name, check] of Object.entries(checks)) {
    if (!name.includes(only)) continue
    for (let turn = 1; turn <= Number(repeat); turn++) {
      const { result, detail } = await runCheck(check)
      console.log(`| ${name}${repeat === '1' ? '' : ` (${turn})`} | ${result} | ${detail.replace(/\s+/g, ' ').replaceAll('|', '/')} |`)
    }
  }
} finally {
  server.close()
  server.closeAllConnections()
  adb('uninstall', APP)
  adb('reverse', '--remove', `tcp:${PORT}`)
  shell(`am clear-debug-app; rm -f ${CHROME_FLAGS}`)
  shell(`rm -f /sdcard/Download/${PICK} /sdcard/Download/vuegodot-demo* /sdcard/Pictures/${PHOTO} /sdcard/vuegodot-proof.xml`)
}
if (lostApprovals.length > 0) console.log(`\nAndroid took the approval of the host back: state ${lostApprovals.join(', ')}`)
console.log(`\n${failures} failed`)
process.exitCode = failures > 0 ? 1 : 0
