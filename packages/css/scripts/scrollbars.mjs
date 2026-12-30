// Shows, drags and presses the scroll bars of the same page in headless Chrome and in the engine, and compares the pictures and
// the scroll positions. Needs a Mac, because Chrome has these bars only there by default.
//
//   GODOT_BIN=… node scripts/scrollbars.mjs [--seed 1] [--count 60] [--ratio 1]
import assert from 'node:assert/strict'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { artifacts, launchChrome, pageDocument, preparePage, runGodot } from './lib.mjs'
import { readPng } from './pixels.mjs'

const { values } = parseArgs({ options: { seed: { type: 'string', default: '1' }, count: { type: 'string', default: '60' }, ratio: { type: 'string', default: '1' } } })
const ratio = Number(values.ratio)
const [WIDTH, HEIGHT, GAP] = [140, 160, 12]
const VIEWPORT = [4 * (WIDTH + GAP) + 3 * GAP, 700]

/** The style of each box, and what is in it. */
const BOXES = {
  plain: ['background: #fff'],
  'on a grey page': [''],
  dark: ['background: #1d232a'],
  'dark theme': ['color-scheme: dark'],
  'light in a dark theme': ['color-scheme: dark; background: #ddd'],
  colours: ['scrollbar-color: rgb(200 30 30) rgb(30 30 200)'],
  'text colour': ['background: #1d232a; color: #a6adbb', '<div class="tall"></div>', 'themed'],
  thin: ['background: #fff; scrollbar-width: thin'],
  'thin colours': ['scrollbar-width: thin; scrollbar-color: rgb(200 30 30) rgb(30 30 200)'],
  'right to left': ['background: #fff; direction: rtl'],
  'both axes': ['background: #fff; overflow: auto', '<div class="tall" style="width: 500px"></div>'],
  // The edge of the border itself is not the same in both, so it has little contrast.
  'round corners': ['background: #fff; border: 4px solid #ddd; border-radius: 30px'],
  'half of it': ['background: #fff; opacity: 0.5'],
  smaller: ['background: #fff; transform: scale(0.5)'],
  'a header': ['background: #fff', '<div style="position: sticky; top: 0; height: 30px; background: #fc6; z-index: 3"></div><div class="tall"></div>'],
  long: ['background: #fff', '<div class="tall" style="height: 20000px"></div>'],
}
const css = `
  body { margin: 0; height: 2100px; background: #eee; font: 16px/24px 'Inter Variable' }
  main { display: grid; grid-template-columns: repeat(4, ${WIDTH}px); gap: ${GAP}px; padding: ${GAP}px }
  main > div { box-sizing: border-box; width: ${WIDTH}px; height: ${HEIGHT}px; overflow-x: hidden; overflow-y: auto }
  .tall { height: 700px } .themed { scrollbar-color: color-mix(in oklch, currentColor 35%, #0000) #0000 }`
const html = `<main>${Object.values(BOXES).map(([style, inside = '<div class="tall"></div>', name = '']) => `<div class="${name}" style="${style}">${inside}</div>`).join('')}</main>`

let seed = Number(values.seed) * 2654435761 % 4294967296
/** A whole number below `limit`. */
const below = (limit) => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return Math.floor(seed / 4294967296 * limit)
}

const page = await preparePage('scrollbars', { html, css, viewport: VIEWPORT, ratio })
const { nodes } = page.chrome
const main = nodes.find((node) => node.tag === 'main')
const boxes = nodes.filter((node) => node.parent === main.id)
const names = [...Object.keys(BOXES), 'the page']
const ids = [...boxes.map((node) => node.id), 1]
const rects = [...boxes.map((node) => node.rect), [0, 0, ...VIEWPORT]]

const AWAY = ['move', VIEWPORT[0] - 60, VIEWPORT[1] - 10]
/** A place on the bar of a box, from 0 at the start to 1. */
const onBar = (index, along) => {
  const [x, y, w, h] = rects[index]
  const [border, half] = [names[index] === 'round corners' ? 4 : 0, names[index] === 'smaller' ? 0.5 : 1]
  return [names[index] === 'right to left' ? x + 7 : x + w - border - 7 * half, y + border + along * (h - 2 * border)]
}

// The page stays where it is, but in the shots of its own bar: else the boxes would move away.
const PAGE = ids.length - 1
// A press on the track turns more pages after a quarter of a second. One that took nearly as long, on a busy computer, is made again.
const LONGEST_MS = 220
// Each shot begins with all boxes at `tops`, moves there from one pixel away, uses the mouse, and waits.
const shots = [
  { label: 'idle', tops: ids.map(() => 0), mouse: [], wait: 0.1, picture: true },
  { label: 'scrolled', tops: ids.map((_, i) => (i === PAGE ? 0 : 37 * i + 90)), mouse: [], wait: 0.1, picture: true },
  ...ids.map((_, i) => ({ label: `mouse over ${names[i]}`, box: i, tops: ids.map((_, n) => (n === PAGE && i !== PAGE ? 0 : 100)), mouse: [['move', ...onBar(i, 0.8)]], wait: 0.4, picture: true })),
  ...Array.from({ length: Number(values.count) }, (_, n) => {
    const box = below(ids.length)
    // Chrome uses whole pixels of the screen for a move, and a mouse is always on one.
    const [from, to] = [below(1000) / 1000, (below(1400) - 200) / 1000].map((along) => onBar(box, along).map((v) => Math.floor(v * ratio) / ratio))
    const mouse = [['move', ...from], ['down', ...from], ['move', ...to], ['move', to[0] + below(60) - 30, to[1]], ['up', ...to]]
    return { label: `press ${n} on ${names[box]}`, box, tops: ids.map((_, i) => (i === box ? below(500) : 0)), mouse, wait: 0.5 }
  }),
].map((shot, n) => ({ ...shot, picture: shot.picture && path.join(artifacts, `scrollbars.${n}.engine.png`), chrome: path.join(artifacts, `scrollbars.${n}.chrome.png`) }))

const chrome = []
const browser = await launchChrome([`--force-device-scale-factor=${ratio}`], { scrollbars: true })
try {
  const tab = await browser.newPage({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] }, deviceScaleFactor: ratio })
  await tab.setContent(pageDocument(html, css))
  await tab.evaluate(() => {
    window.boxes = [...document.querySelectorAll('main > div'), document.documentElement]
    if (boxes.some((box) => box.clientWidth && box.offsetWidth - box.clientLeft * 2 !== box.clientWidth)) throw new Error('This Chrome has scroll bars that take room')
  })
  let tries = 0
  for (let n = 0; n < shots.length; n++) {
    const shot = shots[n]
    await tab.mouse.move(AWAY[1], AWAY[2])
    await tab.evaluate((tops) => boxes.forEach((box, i) => { box.scrollTop = tops[i] + 1; box.scrollTop = tops[i] }), shot.tops)
    await tab.waitForTimeout(60)
    let [down, took] = [0, 0]
    for (const [what, x, y] of shot.mouse) {
      await tab.mouse.move(x, y)
      if (what === 'down') down = performance.now()
      if (what !== 'move') await tab.mouse[what]()
      if (what === 'up') took = performance.now() - down
      // One step in each frame, as in the engine.
      await tab.waitForTimeout(34)
    }
    if (took > LONGEST_MS && ++tries < 100) {
      await tab.mouse.move(AWAY[1], AWAY[2])
      await tab.waitForTimeout(500)
      n--
      continue
    }
    await tab.waitForTimeout(shot.wait * 1000)
    chrome.push(await tab.evaluate(() => boxes.map((box) => box.scrollTop)))
    if (shot.picture) await tab.screenshot({ path: shot.chrome })
  }
} finally {
  await browser.close()
}

const job = { ...page.job, mode: 'rects', hover: true, scrollers: ids, away: AWAY.slice(1), longest: LONGEST_MS, shots }
const { shots: engine, log } = runGodot(job, { draw: true, timeout: 60_000 + shots.length * 2000 })
assert.equal(engine.length, shots.length, log.join('\n'))

/** How many pixels of a part of the page differ clearly, and by how much at most. */
function difference(shot, [x, y, w, h]) {
  const [a, b] = [readPng(shot.chrome), readPng(shot.picture)]
  assert.deepEqual([a.width, a.height], [b.width, b.height])
  let [count, worst] = [0, 0]
  for (let py = Math.round(y * ratio); py < Math.min(a.height, Math.round((y + h) * ratio)); py++) {
    for (let px = Math.round(x * ratio); px < Math.min(a.width, Math.round((x + w) * ratio)); px++) {
      const at = (py * a.width + px) * 3
      const off = Math.max(...[0, 1, 2].map((c) => Math.abs(a.rgb[at + c] - b.rgb[at + c])))
      worst = Math.max(worst, off)
      if (off > 40) count++
    }
  }
  return [count, worst]
}

let failures = 0
const complain = (text) => {
  failures++
  console.log(text)
}
shots.forEach((shot, n) => {
  if (shot.picture) {
    for (const [i, rect] of rects.entries()) {
      if (shot.box !== undefined && shot.box !== i) continue
      const area = i === PAGE ? [VIEWPORT[0] - 16, 0, 16, VIEWPORT[1]] : rect
      const [count, worst] = difference(shot, area)
      // The round ends of a thumb can differ in some pixels.
      if (count > 6) complain(`${shot.label}: ${names[i]}: ${count} pixels differ, by up to ${worst}`)
    }
  } else if (Math.abs(chrome[n][shot.box] - engine[n][shot.box]) > 1) {
    complain(`${shot.label} (${shot.mouse[1].slice(1).map(Math.round)} to ${shot.mouse[2].slice(1).map(Math.round)}, from ${shot.tops[shot.box]}): ${engine[n][shot.box]}, Chrome ${chrome[n][shot.box]}`)
  }
})
const presses = shots.filter((shot) => !shot.picture).length
console.log(`${shots.length - presses} pictures and ${presses} presses, ${failures} differences`)
process.exitCode = failures ? 1 : 0
