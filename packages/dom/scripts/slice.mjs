// Runs one Vue page through the same steps in Chrome and on the engine, and
// compares the HTML and every box after each step. Needs what `bench.mjs` needs and Google Chrome.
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
console.log('| step | HTML equal | boxes within 1 px |\n|---|---|---|')
let failed = false
chrome.forEach((expected, index) => {
  const actual = godot[index]
  const off = expected.boxes.filter((box, at) => !actual.boxes[at] || box[0] !== actual.boxes[at][0] || box.slice(1).some((value, k) => Math.abs(value - actual.boxes[at][k + 1]) > 1))
  const same = expected.html === actual.html
  console.log(`| ${expected.step} | ${same ? 'yes' : 'NO'} | ${expected.boxes.length - off.length} of ${expected.boxes.length} |`)
  if (!same || off.length || expected.boxes.length !== actual.boxes.length) {
    failed = true
    if (!same) console.log(`chrome ${expected.html}\ngodot  ${actual.html}`)
    for (const box of off.slice(0, 8)) console.log(`  ${box.join(' ')}  <-> ${actual.boxes[expected.boxes.indexOf(box)]?.slice(1).join(' ')}`)
  }
})
if (log.length) console.log([...new Set(log)].slice(0, 5).join('\n'))
process.exitCode = failed ? 1 : 0
