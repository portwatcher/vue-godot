// Runs one Vue page through the same steps in Chrome and on the engine, and
// compares the HTML, every box, the events, the focus and the scroll position after each step.
// Both get real touch and key input. Needs what `bench.mjs` needs and Google Chrome.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { pageDocument } from '../../css/scripts/lib.mjs'
import { artifacts, bundle, createProject, root, runProject, surfaceJob, VIEWPORT } from './lib.mjs'

const { sheet, job } = await surfaceJob(fs.readFileSync(path.join(root, 'bench/slice.vue'), 'utf8'), ['badge-primary'])
const script = path.join(artifacts, 'slice-browser.js')

async function inChrome() {
  await bundle('slice-browser.ts', script, 'iife')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] }, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    await page.exposeFunction('sendInput', (kind, ...values) => {
      if (kind === 'tap') return page.touchscreen.tap(...values)
      return kind === 'type' ? page.keyboard.type(...values) : page.keyboard.press(...values)
    })
    await page.setContent(pageDocument('', sheet))
    // The page has no text yet, so the browser would not load the font by itself.
    await page.evaluate((family) => Promise.all([400, 700].map((weight) => document.fonts.load(`${weight} 16px '${family}'`))), job.font.family)
    await page.addScriptTag({ path: script })
    const snapshots = await page.evaluate(() => globalThis.runSlice())
    await page.evaluate(() => scrollTo(0, 0))
    await page.screenshot({ path: path.join(artifacts, 'slice.chrome.png') })
    return snapshots
  } finally {
    await browser.close()
  }
}
async function inGodot() {
  await createProject('slice-godot.ts')
  return runProject('slice', { ...job, picture: path.join(artifacts, 'slice.godot.png') }, { window: true })
}

const [chrome, { answer: godot, log }] = await Promise.all([inChrome(), inGodot()])
console.log('| step | HTML equal | boxes within 1 px | events equal | focus, scroll, text equal |\n|---|---|---|---|---|')
/**
 * Known differences to Chrome, all in `docs/dom.md`:
 * - after a tap Chrome sends the mouse events between `pointerout` and `focusin`, here they come with their pointer event;
 * - Chrome tells the `focusout` of an element that is removed (its `related` is empty);
 * - Chrome sends `beforeinput` for Enter in a field with one line.
 */
function comparable(events, step) {
  const mouse = events.filter((event) => event.startsWith('mouse'))
  const others = events.filter((event) => !event.startsWith('mouse') && !event.endsWith(':removed') && !(step === 'key Enter' && event.startsWith('beforeinput')))
  return [...others, '|', ...mouse].join(' ')
}
let failed = false
let exact = 0
chrome.forEach((expected, index) => {
  const actual = godot[index]
  const off = expected.boxes.filter((box, at) => !actual.boxes[at] || box[0] !== actual.boxes[at][0] || box.slice(1).some((value, k) => Math.abs(value - actual.boxes[at][k + 1]) > 1))
  const same = expected.html === actual.html
  const events = comparable(expected.events, expected.step) === comparable(actual.events, expected.step)
  if (expected.events.join() === actual.events.join()) exact++
  const state = expected.state === actual.state
  console.log(`| ${expected.step} | ${same ? 'yes' : 'NO'} | ${expected.boxes.length - off.length} of ${expected.boxes.length} | ${events ? 'yes' : 'NO'} | ${state ? 'yes' : 'NO'} |`)
  if (!events) console.log(`chrome ${expected.events.join(' ')}\ngodot  ${actual.events.join(' ')}`)
  if (!state) console.log(`chrome ${expected.state}\ngodot  ${actual.state}`)
  if (!same || !events || !state || off.length || expected.boxes.length !== actual.boxes.length) {
    failed = true
    if (!same) console.log(`chrome ${expected.html}\ngodot  ${actual.html}`)
    for (const box of off.slice(0, 8)) console.log(`  ${box.join(' ')}  <-> ${actual.boxes[expected.boxes.indexOf(box)]?.slice(1).join(' ')}`)
  }
})
console.log(`${exact} of ${chrome.length} steps have the same events in exactly the same order`)
if (log.length) console.log([...new Set(log)].slice(0, 5).join('\n'))
process.exitCode = failed ? 1 : 0
