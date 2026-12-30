// Lays out the same page in headless Chrome and in the engine, and compares box by box.
//
//   GODOT_BIN=… node scripts/parity.mjs [fixture …] [--html file --css file --name page] [--font family=file …] [--viewport 412x915] [--ratio 2.625] [--picture] [--limit 40] [--min 95] [--shipped] [--web]
//
// `--picture` also compares the two pictures and lists the elements that look different.
// `--min` is a test: it fails when fewer percent of the elements, the text boxes or (with `--picture`) the pixels agree.
// `--shipped` loads the add-on as an app does, with the debug library.
// `--web` runs the engine in Chrome too, as a web export with the release library. Needs the export templates of Godot.
// `--css` takes final CSS. Without it, Tailwind and daisyUI build the CSS of the fixture.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { artifacts, FIXTURES, preparePage, runGodot } from './lib.mjs'
import { runGodotOnWeb } from './web.mjs'
import { comparePictures } from './pixels.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    html: { type: 'string' },
    css: { type: 'string' },
    name: { type: 'string', default: 'page' },
    font: { type: 'string', multiple: true, default: [] },
    picture: { type: 'boolean', default: false },
    viewport: { type: 'string', default: '412x915' },
    ratio: { type: 'string', default: '1' },
    limit: { type: 'string', default: '40' },
    min: { type: 'string', default: '0' },
    shipped: { type: 'boolean', default: false },
    web: { type: 'boolean', default: false },
  },
})
const names = positionals.length ? positionals : values.html ? [values.name] : FIXTURES
const percent = (part, whole) => (whole ? ((100 * part) / whole).toFixed(1) : '0.0')
const share = (part, whole) => (whole ? `${part}/${whole} (${percent(part, whole)} %)` : 'none on the page')
const failures = []
const demand = (what, part, whole) => {
  if (100 * part < Number(values.min) * whole) failures.push(`${what}: ${part} of ${whole} agree`)
}
const describe = (node, nodes) => {
  if (node.text !== undefined) return `"${node.text.trim().slice(0, 28)}"`
  const label = (node.attributes.class ?? '').split(/\s+/).slice(0, 3).join('.')
  return `${node.tag}${label ? `.${label}` : ''}`.slice(0, 44) + (node.parent ? '' : ` (${nodes.length} nodes)`)
}

for (const name of names) {
  const page = await preparePage(name, {
    html: values.html && fs.readFileSync(values.html, 'utf8'),
    css: values.css && fs.readFileSync(values.css, 'utf8'),
    viewport: values.viewport.split('x').map(Number),
    ratio: Number(values.ratio),
    fonts: values.font.map((text) => {
      const [family, file] = text.split('=')
      return { family, file }
    }),
  })
  const picture = path.join(artifacts, `${name}.godot.png`)
  const job = { ...page.job, mode: 'rects', ...(values.picture ? { picture } : {}) }
  const answer = values.web ? await runGodotOnWeb(job) : runGodot(job, { draw: values.picture, shipped: values.shipped })
  const elements = { all: 0, exact: 0, off: [] }
  const texts = { all: 0, exact: 0, widths: [], off: [] }
  const shapes = page.chrome.nodes.filter((node) => node.shape).length
  for (const node of page.chrome.nodes) {
    if (node.shape) continue
    const isText = node.text !== undefined
    if (isText ? node.rect[2] === 0 : node.hidden || (node.rect[2] === 0 && node.rect[3] === 0)) continue
    const mine = answer.rects[node.id - 1]
    const delta = mine.map((v, i) => v - node.rect[i])
    const worst = mine[2] < 0 ? Infinity : Math.max(...delta.map(Math.abs))
    const group = isText ? texts : elements
    group.all++
    if (worst <= 1) group.exact++
    else group.off.push({ node, mine, delta, worst })
    if (isText && node.lines.length === 1 && mine[2] >= 0) group.widths.push(Math.abs(delta[2]) / node.rect[2])
  }
  if (shapes) console.log(`\n${name}: ${shapes} nodes inside <svg> are not compared as boxes`)
  // A page can have no text, but never no elements.
  if (!elements.all) failures.push(`${name}: no element to compare`)
  demand(`${name}, elements`, elements.exact, elements.all)
  demand(`${name}, text boxes`, texts.exact, texts.all)
  const widths = texts.widths.sort((a, b) => a - b)
  console.log(`\n## ${name} — Chrome ${page.chrome.version}, ${values.viewport}, ratio ${values.ratio}`)
  console.log(`elements within 1 px: ${share(elements.exact, elements.all)}`)
  console.log(`text boxes within 1 px: ${share(texts.exact, texts.all)}`)
  if (widths.length) {
    console.log(
      `text advance error of one-line texts: median ${(100 * widths[widths.length >> 1]).toFixed(3)} %, ` +
        `worst ${(100 * widths.at(-1)).toFixed(3)} % (${widths.length} texts)`,
    )
  }
  const off = [...elements.off, ...texts.off].sort((a, b) => a.node.id - b.node.id)
  if (off.length) {
    console.log('\n| id | node | Chrome x,y,w,h | engine x,y,w,h | dx,dy,dw,dh |\n|---|---|---|---|---|')
    const show = (list) => list.map((v) => v.toFixed(1)).join(', ')
    for (const { node, mine, delta } of off.slice(0, Number(values.limit))) {
      const engine = mine[2] < 0 ? 'no box' : show(mine)
      console.log(`| ${node.id} | ${describe(node, page.chrome.nodes)} | ${show(node.rect)} | ${engine} | ${mine[2] < 0 ? '' : show(delta)} |`)
    }
  }
  if (values.picture) {
    const pixels = comparePictures(path.join(artifacts, `${name}.chrome.png`), picture, page.chrome.nodes, { ratio: Number(values.ratio) })
    console.log(`\npixels that differ: ${pixels.different}/${pixels.pixels} (${((100 * pixels.different) / pixels.pixels).toFixed(2)} %), mean channel difference ${pixels.mean.toFixed(2)}`)
    demand(`${name}, pixels`, pixels.pixels - pixels.different, pixels.pixels)
    if (pixels.regions.length) {
      console.log('\n| id | node | pixels that differ | part of its area |\n|---|---|---|---|')
      for (const region of pixels.regions.slice(0, Number(values.limit))) {
        const node = page.chrome.nodes[region.id - 1]
        console.log(`| ${region.id} | ${node ? describe(node, page.chrome.nodes) : 'outside'} | ${region.different} | ${percent(region.different, region.pixels)} % |`)
      }
    }
  }
  if (answer.log.length) console.log(`\nGodot log: ${[...new Set(answer.log)].slice(0, 5).join('\n')}`)
}
if (failures.length) {
  console.log(`\nFailed, at least ${values.min} % have to agree:\n${failures.join('\n')}`)
  process.exitCode = 1
}
