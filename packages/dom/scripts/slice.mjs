// Runs two Vue pages through the same steps in Chrome and on the engine, and
// compares the HTML, every box, the events, the focus and the scroll position after each step.
// Then the engine runs `bench/checks.ts` alone.
// Both get real touch and key input. Needs what `bench.mjs` needs and Google Chrome, or another build of it in `CHROME_BIN`.
// `--vapor` compiles the same pages with Vue 3.6 to Vapor components, for Chrome and for the engine.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium } from 'playwright-core'
import { pageDocument } from '../../css/scripts/lib.mjs'
import { appAlias, bundle, VUE_VAPOR } from './bundle.mjs'
import { firstDifference } from './difference.mjs'
import { artifacts, createProject, project, root, runProject, surfaceJob, VIEWPORT } from './lib.mjs'

const mode = process.argv.includes('--vapor') ? { vue: VUE_VAPOR, vapor: {}, app: 'vapor' } : {}
const pages = ['slice', 'controls', 'tab'].map((name) => fs.readFileSync(path.join(root, `bench/${name}.vue`), 'utf8'))
const { sheet, job } = await surfaceJob([...pages, fs.readFileSync(path.join(root, 'bench/checks.ts'), 'utf8')].join('\n'), ['badge-primary', 'transition-opacity', 'duration-200', 'ease-linear'])
const script = path.join(artifacts, 'slice-browser.js')

/** Pictures of any size: `/name-60x40.png`. Counts the requests. */
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const rows = Buffer.alloc(height * (width * 3 + 1))
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 3; x++) rows[y * (width * 3 + 1) + 1 + x] = (x ^ y) & 255
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const requests = { chrome: [], godot: [] }
const server = http.createServer(({ url }, response) => {
  const [, who, name, width, height] = /^\/(\w+)\/(\w+)(?:-(\d+)x(\d+))?\.png(?:\?.*)?$/.exec(url) ?? []
  requests[who]?.push(name)
  if (!width) return response.writeHead(404).end()
  const control = name === 'plain' ? {} : { 'cache-control': name === 'fresh' ? 'no-store' : 'max-age=3600' }
  response.writeHead(200, { 'content-type': 'image/png', ...control }).end(png(Number(width), Number(height)))
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const address = (who) => `${origin}/${who}`

async function inChrome() {
  await bundle('bench/slice-browser.ts', script, { format: 'iife', ...mode })
  const { CHROME_BIN: executablePath } = process.env
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) })
  try {
    const context = await browser.newContext({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] }, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    const devtools = await context.newCDPSession(page)
    await page.exposeFunction('sendInput', async (kind, ...values) => {
      if (kind === 'tap') return page.touchscreen.tap(...values)
      if (kind === 'resize') return page.setViewportSize({ width: values[0], height: values[1] })
      if (kind === 'drag') {
        const [x, y, toX, toY] = values
        const send = (type, ...touchPoints) => devtools.send('Input.dispatchTouchEvent', { type, touchPoints })
        await send('touchStart', { x, y })
        for (let step = 1; step <= 4; step++) await send('touchMove', { x: x + ((toX - x) * step) / 4, y: y + ((toY - y) * step) / 4 })
        await send('touchEnd')
        // Chrome ignores a tap while the page still moves from the drag.
        return page.waitForTimeout(500)
      }
      return kind === 'type' ? page.keyboard.type(...values) : page.keyboard.press(...values)
    })
    await page.setContent(pageDocument('', sheet))
    // The page has no text yet, so the browser would not load the font by itself.
    await page.evaluate((family) => Promise.all([400, 700].map((weight) => document.fonts.load(`${weight} 16px '${family}'`))), job.font.family)
    await page.addScriptTag({ path: script })
    const snapshots = {}
    for (const name of ['slice', 'controls']) {
      await page.evaluate(() => scrollTo(0, 0))
      snapshots[name] = await page.evaluate(([name, address]) => globalThis.runSlice(name, { address }), [name, address('chrome')])
    }
    await page.screenshot({ path: path.join(artifacts, 'slice.chrome.png') })
    return snapshots
  } finally {
    await browser.close()
  }
}
async function inGodot() {
  await createProject('slice-godot.ts', { alias: appAlias() })
  await bundle('bench/slice-godot.ts', path.join(project, 'dist/main.js'), mode)
  return runProject('slice', { ...job, picture: path.join(artifacts, 'slice.godot.png'), address: address('godot') }, { window: true })
}

const [chrome, { answer: godot, log }] = await Promise.all([inChrome(), inGodot()])
server.close()
console.log('| step | HTML equal | boxes within 1 px | events equal | focus, scroll, text equal |\n|---|---|---|---|---|')
/**
 * Known differences to Chrome, all in `docs/dom.md`. The mouse has its own list, because Chrome moves the focus
 * between `mousedown` and `mouseup`.
 * - Chrome tells the `focusout` of an element that is removed (its `related` is empty);
 * - Chrome sends `beforeinput` for Enter in a field with one line;
 * - a tap on plain content of a dialog gives the dialog the focus in Chrome.
 */
function comparable(events, step) {
  const mouse = events.filter((event) => event.startsWith('mouse'))
  const others = events.filter((event) => !/^mouse|:removed$|^focus(in|out):dialog$/.test(event) && !(step === 'key Enter' && event.startsWith('beforeinput')))
  return [...others, '|', ...mouse].join(' ')
}
/** The part of `text` around the first character that `other` does not have. */
let failed = false
let exact = 0
let count = 0
const boxes = [0, 0]
const plain = (text) => text.replaceAll(address('chrome'), address('godot'))
for (const [page, steps] of Object.entries(chrome)) steps.forEach((expected, index) => {
  const actual = godot.snapshots[page][index]
  count++
  const off = expected.boxes.filter((box, at) => !actual.boxes[at] || box[0] !== actual.boxes[at][0] || box.slice(1).some((value, k) => Math.abs(value - actual.boxes[at][k + 1]) > 1))
  const same = plain(expected.html) === actual.html
  boxes[0] += expected.boxes.length - off.length
  boxes[1] += expected.boxes.length
  const events = comparable(expected.events, expected.step) === comparable(actual.events, expected.step)
  if (expected.events.join() === actual.events.join()) exact++
  const state = expected.state === actual.state
  console.log(`| ${expected.step} | ${same ? 'yes' : 'NO'} | ${expected.boxes.length - off.length} of ${expected.boxes.length} | ${events ? 'yes' : 'NO'} | ${state ? 'yes' : 'NO'} |`)
  if (!events) console.log(`chrome ${expected.events.join(' ')}\ngodot  ${actual.events.join(' ')}`)
  if (!state) console.log(`chrome ${expected.state}\ngodot  ${actual.state}`)
  if (!same || !events || !state || off.length || expected.boxes.length !== actual.boxes.length) {
    failed = true
    if (!same) console.log(`chrome ${firstDifference(plain(expected.html), actual.html)}\ngodot  ${firstDifference(actual.html, plain(expected.html))}`)
    for (const box of off.slice(0, 8)) console.log(`  ${box.join(' ')}  <-> ${actual.boxes[expected.boxes.indexOf(box)]?.slice(1).join(' ')}`)
  }
})
console.log(`${boxes.join(' of ')} boxes are within 1 px. ${exact} of ${count} steps have the same events in exactly the same order`)
for (const { name, passed, found } of godot.checks) {
  console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: ${found}`)
  failed ||= !passed
}
// The checks load these three in several sizes and ask for each once.
const [asked, wanted] = [requests.godot.filter((name) => !/^(big|fresh|plain|page)/.test(name)), requests.chrome].map((names) => names.sort().join(' '))
const [big, fresh, signed] = ['big', 'fresh', 'plain'].map((picture) => requests.godot.filter((name) => name === picture).length)
console.log(`requests for pictures: ${asked} (Chrome: ${wanted}), the big one ${big} time, the one that may not be stored ${fresh} time, the one with three signatures ${signed} time`)
failed ||= asked !== wanted || big !== 1 || fresh !== 1 || signed !== 1
if (log.length) console.log([...new Set(log)].slice(0, 5).join('\n'))
process.exitCode = failed ? 1 : 0
