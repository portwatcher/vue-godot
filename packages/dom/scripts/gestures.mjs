// Sends a wheel, a finger and two fingers to an Android emulator with root, and checks how far the page goes.
//
//   ANDROID_SERIAL=… npm run test:gestures --workspace=packages/dom -- --install [--drags]
//
// Without `--install` it takes the app that is there. The project of the app switches
// `input_devices/pointing/android/enable_pan_and_scale_gestures` on, and with `--drags` it leaves the setting off, as most projects do.
// Needs what `bench.mjs` needs, the Android build of `packages/css`, and an emulator with 1080 x 2400 pixels, 420 dpi and `adb root`.
// `ADB` is the path of adb. It leaves the app on the device.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { artifacts, exportAndroid, surfaceJob } from './lib.mjs'

const APP = 'org.vuegodot.gestures'
const apk = path.join(artifacts, 'gestures.apk')
const adb = (...args) => execFileSync(process.env.ADB ?? 'adb', args, { encoding: 'utf8', maxBuffer: 1 << 26 })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
if (process.argv.includes('--install')) {
  const { job } = await surfaceJob('')
  await exportAndroid('gestures.ts', { apk, app: APP, name: 'gestures', arch: 'arm64', job, options: {}, settings: `[input_devices]\npointing/android/enable_pan_and_scale_gestures=${!process.argv.includes('--drags')}\n` })
  adb('install', '-r', apk)
}
adb('root')
adb('wait-for-device')
adb('shell', 'am', 'force-stop', APP)
adb('logcat', '-c')
adb('shell', 'am', 'start', '-n', `${APP}/com.godot.game.GodotAppLauncher`)
const read = () => adb('logcat', '-d', '-s', 'godot').split('\n').flatMap((line) => /GESTURE (\{.*\})/.exec(line)?.[1] ?? []).map((text) => JSON.parse(text))
for (let count = 0; count < 60 && !read().some(({ kind }) => kind === 'ready'); count++) await sleep(500)
await sleep(2000)
console.log(JSON.stringify(read()[0]))

const at = (x, y) => [[3, 53, Math.round((x / 1080) * 32767)], [3, 54, Math.round((y / 2400) * 32767)]]
/** Fingers that go `way` pixels of the screen up in steps, and rest before they go. */
const fingers = (columns, way, steps) => {
  const lines = []
  const send = (...events) => { for (const event of [...events, [0, 0, 0]]) lines.push(`sendevent /dev/input/event1 ${event.join(' ')}`) }
  columns.forEach((x, slot) => send([3, 47, slot], [3, 57, 10 + slot], ...at(x, 1600), [3, 58, 500], ...(slot ? [] : [[1, 330, 1]])))
  for (let step = 1; step <= steps; step++) send(...columns.flatMap((x, slot) => [[3, 47, slot], ...at(x, 1600 - (way * step) / steps)]))
  lines.push('sleep 0.3')
  columns.forEach((_, slot) => send([3, 47, slot], [3, 57, -1], ...(slot === columns.length - 1 ? [[1, 330, 0]] : [])))
  return ['shell', lines.join(';')]
}
const top = () => read().filter(({ kind }) => kind === 'rest').at(-1)?.top ?? 0
/** The first finger alone, then a second one, and both go apart: Godot takes the drag away and sends gestures. */
const joined = () => {
  const [, first] = fingers([540], 420, 14)
  const lines = first.split(';').filter((line) => line !== 'sleep 0.3').slice(0, -4)
  const send = (...events) => { for (const event of [...events, [0, 0, 0]]) lines.push(`sendevent /dev/input/event1 ${event.join(' ')}`) }
  send([3, 47, 1], [3, 57, 21], ...at(700, 1500), [3, 58, 500])
  for (let step = 1; step <= 14; step++) send([3, 47, 0], ...at(540 - step * 10, 1180 - step * 30), [3, 47, 1], ...at(700 + step * 10, 1500 - step * 30))
  lines.push('sleep 0.3')
  send([3, 47, 0], [3, 57, -1])
  send([3, 47, 1], [3, 57, -1], [1, 330, 0])
  return ['shell', lines.join(';')]
}
let failed = false
const SLOP = 8
for (const [name, command, way, clicks = 0, within = 1] of [
  ['one notch', ['shell', 'input', 'mouse', 'scroll', '540', '1200', '--axis', 'VSCROLL,-1'], 64],
  ['three notches', ['shell', 'input', 'mouse', 'scroll', '540', '1200', '--axis', 'VSCROLL,-3'], 192],
  ['one finger, 630 pixels of the screen', fingers([540], 630, 20), 630 / 2.625 - SLOP],
  ['two fingers, 630 pixels of the screen', fingers([400, 700], 630, 20), 630 / 2.625 - SLOP],
  ['two fingers, 84 pixels of the screen', fingers([400, 700], 84, 8), 84 / 2.625 - SLOP],
  ['a second finger joins, 840 pixels of the screen', joined(), 840 / 2.625 - SLOP, 0, 30],
  ['one finger that taps', fingers([540], 0, 0), 0, 1],
]) {
  const [before, count] = [top(), read().length]
  adb(...command)
  await sleep(2500)
  const events = read().slice(count)
  const sum = (kind, field) => events.filter((event) => event.kind === kind).reduce((all, event) => all + event[field], 0)
  const kinds = Object.groupBy(events, ({ kind }) => kind)
  const moved = top() - before
  const passed = Math.abs(moved - way) <= within && (kinds.click?.length ?? 0) === clicks
  failed ||= !passed
  console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: page ${moved.toFixed(1)}, expected ${way.toFixed(1)}; wheel ${sum('wheel', 'deltaY').toFixed(1)}, pan ${sum('godot pan', 'y').toFixed(1)}, drag ${sum('godot drag', 'y').toFixed(1)} |`, Object.entries(kinds).map(([kind, list]) => `${kind} ${list.length}`).join(', '))
}
if (failed) process.exitCode = 1
