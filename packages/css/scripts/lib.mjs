// Shared steps of the fixture build, the benchmark and the parity tool.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { compile } from '@tailwindcss/node'
import { windowless } from './windowless.mjs'
import { compileCss } from '../dist/compiler/index.js'
import { ChangeBatch } from '../dist/index.js'

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const artifacts = path.join(packageRoot, '.artifacts')
const require = createRequire(import.meta.url)

export const FONT = {
  family: 'Inter Variable',
  file: require.resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),
}

/** The same typeface with an optical size axis, for the pages that ask for it. */
const EXTRA_FONTS = {
  'text-looks': [{ family: 'Inter Optical', file: require.resolve('@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2') }],
}

/** Rules for `<html>`, which a fixture cannot give a class. */
const EXTRA_CSS = {
  'moved-page': 'html { background: #cde; translate: 0 -300px; rotate: 8deg }',
}

/** Pixels that a notch of a mouse wheel scrolls, as in Chrome on the same system. */
export const NOTCH = process.platform === 'darwin' ? 40 : 100

/** The public pages, which every tool uses by default. */
export const FIXTURES = ['login-card', 'layout-mix', 'controls', 'list', 'pictures', 'blurs', 'shadows', 'wrapping', 'languages', 'icons', 'gradients', 'parts', 'text-looks', 'borders', 'grid-areas', 'shorthands', 'line-ends', 'long-options', 'z-index-clip', 'inline-boxes', 'lists', 'input-case', 'underlines', 'bold-faces', 'text-areas', 'markers', 'nowrap', 'punctuation', 'same-texts', 'scrolled', 'origins', 'moved-page', 'app-forms']
/** Tailwind only writes classes that it sees; these are the ones the benchmark adds. */
export const BENCH_CLASSES = ['opacity-60', 'btn-active', 'w-full', 'bg-red-500', 'transition-none']

export function fixtureHtml(name) {
  if (name === 'list') return listHtml()
  if (name === 'pictures') return picturesHtml()
  if (name === 'blurs') return blursHtml()
  return fs.readFileSync(path.join(packageRoot, 'fixtures', `${name}.html`), 'utf8')
}

/** 143 rows of 7 elements: 1,004 elements with the page and the list. */
function listHtml() {
  const rows = Array.from({ length: 143 }, (_, i) => `
  <li class="list-row flex items-center gap-3 border-b border-base-300 px-4 py-3">
    <div class="size-10 shrink-0 rounded-box bg-primary/20"></div>
    <div class="min-w-0 flex-1"><p class="truncate text-sm font-semibold">Conversation number ${i + 1}</p><p class="truncate text-xs text-base-content/60">The latest message of this entry, long enough to be cut</p></div>
    <span class="badge badge-sm ${i % 3 ? 'badge-ghost' : 'badge-primary'}">${i % 60} min</span>
    <button class="btn btn-ghost btn-xs">Open</button>
  </li>`)
  return `<ul class="list bg-base-100">${rows.join('')}</ul>`
}

/** A PNG of 96 x 64 pixels: soft colours, and a dark edge that shows what is cut off. */
function testPicture() {
  const [width, height] = [96, 64]
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = x < 4 || y < 4 || x >= width - 4 || y >= height - 4
      rows.set(edge ? [20, 30, 60] : [90 + x, 220 - y * 2, 140 + y], y * (width * 3 + 1) + 1 + x * 3)
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const PNG_URL = 'data:image/png;base64,'

/** Pictures with every `object-fit`, sizes from the ratio, a place for a Godot control, and things that move. */
function picturesHtml() {
  const image = (classes, more = '') => `<img class="${classes}" src="${PNG_URL}${testPicture().toString('base64')}" ${more}>`
  const fits = ['object-fill', 'object-contain', 'object-cover', 'object-none', 'object-scale-down', 'object-cover object-left']
  return `<main class="flex flex-col gap-4 p-4">
  <div class="flex flex-wrap gap-3">${fits.map((fit) => image(`size-24 bg-base-300 ${fit}`)).join('')}</div>
  <div class="flex items-start gap-3">${image('size-20 rounded-full object-cover')}${image('h-16 w-40 rounded-2xl object-cover')}${image('w-12 rounded')}</div>
  <div class="flex items-start gap-3">${image('w-32')}${image('h-10')}${image('', 'width="60"')}</div>
  <div class="w-60">${image('w-full rounded-box border border-base-300')}</div>
  <div id="host" class="h-16 w-40 border border-base-300"></div>
  <div id="fade" class="h-8 w-20 bg-primary transition-opacity duration-300">Fade</div>
  <div id="grow" class="h-8 w-20 bg-secondary transition-all duration-200"></div>
</main>`
}

/** Blurred pictures alone, in clips with round corners, enlarged, with a border and a background, and of several strengths. */
function blursHtml() {
  const image = (classes) => `<img class="${classes}" src="${PNG_URL}${testPicture().toString('base64')}">`
  const card = (outer, classes) => `<div class="overflow-hidden ${outer}">${image(`size-full object-cover ${classes}`)}</div>`
  return `<main class="flex flex-col gap-8 p-6">
  <div class="flex gap-6">${card('h-40 w-32 rounded-box', 'scale-110 blur-xl')}${card('h-40 w-32 rounded-box border border-base-300', 'scale-110 blur-md')}${card('size-20 rounded-full', 'blur-sm')}</div>
  <div class="flex gap-10 px-4">${image('h-20 w-28 blur-xs')}${image('h-20 w-28 rounded-2xl blur-sm')}</div>
  <div class="flex gap-10 px-4">${image('h-28 w-28 object-contain bg-warning blur-sm')}${image('h-28 w-28 rounded-box border-8 border-primary object-cover blur-[6px]')}</div>
  <div class="rounded-box overflow-hidden p-3 bg-base-300"><div class="overflow-hidden rounded-xl h-24">${image('w-full h-full object-cover blur-2xl opacity-70')}</div></div>
  <div class="flex gap-10 px-4">${image('h-20 w-28 object-cover shadow-xl blur-[1px]')}${image('h-20 w-28 blur-none')}</div>
</main>`
}

/** Runs Tailwind over the class names of `html`. */
export async function tailwind(html, extraClasses = []) {
  const cssFile = path.join(packageRoot, 'fixtures/app.css')
  const compiler = await compile(fs.readFileSync(cssFile, 'utf8'), {
    base: path.dirname(cssFile),
    onDependency() {},
  })
  const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/))
  return compiler.build([...new Set([...classes, ...extraClasses])])
}

export function pageDocument(html, css, fonts = [FONT]) {
  // Without the minimum, Chrome makes a page that is wider than the window smaller, as phones do.
  const face = ({ family, file }) =>
    `@font-face{font-family:'${family}';font-weight:100 900;src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}) format('woff2-variations')}`
  return `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, minimum-scale=1">
<style>${fonts.map(face).join('')}</style>
<style>${css}</style></head><body>${html}</body></html>`
}

/** Headless Chrome: the one of `CHROME_BIN`, or the installed one. Playwright hides its scroll bars unless told not to. */
export async function launchChrome(args = [], { scrollbars = false } = {}) {
  const { chromium } = await import('playwright-core')
  return chromium.launch({ ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }), headless: true, args, ignoreDefaultArgs: scrollbars ? ['--hide-scrollbars'] : [] })
}

/** Opens the page in headless Chrome and returns its source tree and its boxes. `play` gets the page of Playwright after that, and what it returns is `played`. */
export async function readInChrome(documentHtml, { width = 412, height = 915, ratio = 1, play } = {}) {
  const browser = await launchChrome([`--force-device-scale-factor=${ratio}`])
  try {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: ratio, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    // 0 is the ratio of the browser itself. An emulated one only enlarges the picture; a phone puts boxes on its pixels.
    const devtools = await context.newCDPSession(page)
    await devtools.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: true })
    await page.setContent(documentHtml)
    await page.evaluate(() => document.fonts.ready)
    // A fixture says with this attribute how far a box is scrolled when the picture is taken.
    await page.evaluate(() => document.querySelectorAll('[data-scroll-top]').forEach((box) => (box.scrollTop = Number(box.dataset.scrollTop))))
    const nodes = await page.evaluate(() => {
      const out = []
      const isSeen = (node) => node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      const isShape = (node) => node instanceof SVGElement && node.ownerSVGElement !== null
      const union = (rects) => {
        const [x, y] = [Math.min(...rects.map((r) => r.left)), Math.min(...rects.map((r) => r.top))]
        return new DOMRect(x, y, Math.max(...rects.map((r) => r.right)) - x, Math.max(...rects.map((r) => r.bottom)) - y)
      }
      const visit = (node, parent) => {
        const id = out.length + 1
        if (node.nodeType === Node.TEXT_NODE) {
          const range = document.createRange()
          range.selectNodeContents(node)
          const all = [...range.getClientRects()]
          // A line that ends with an ellipsis comes twice: the whole text, and then the part that shows.
          const isWhole = (line, next) => next && next.x === line.x && next.y === line.y && next.height === line.height && next.width < line.width
          const lines = all.filter((line, index) => !isWhole(line, all[index + 1]))
          const r = lines.length === all.length ? range.getBoundingClientRect() : union(lines)
          const host = node.parentElement
          out.push({ id, parent, seen: isSeen(host), shape: isShape(host) || host instanceof SVGElement, text: node.data, rect: [r.x + scrollX, r.y + scrollY, r.width, r.height], lines: lines.map((line) => [line.x + scrollX, line.y + scrollY, line.width, line.height]) })
          return
        }
        if (node.nodeType !== Node.ELEMENT_NODE || node.tagName === 'HEAD') return
        const r = node.getBoundingClientRect()
        out.push({
          id,
          parent,
          tag: node.localName,
          attributes: Object.fromEntries([...node.attributes].map((a) => [a.name, a.value])),
          rect: [r.x + scrollX, r.y + scrollY, r.width, r.height],
          seen: isSeen(node),
          shape: isShape(node),
          hidden: getComputedStyle(node).display === 'none',
          cursor: getComputedStyle(node).cursor,
        })
        node.childNodes.forEach((child) => visit(child, id))
      }
      visit(document.documentElement, 0)
      return out
    })
    // macOS makes text bolder; phones do not.
    await page.addStyleTag({ content: '* { -webkit-font-smoothing: antialiased }' })
    const { data } = await devtools.send('Page.captureScreenshot', { format: 'png' })
    return { nodes, screenshot: Buffer.from(data, 'base64'), version: browser.version(), played: await play?.(page, nodes) }
  } finally {
    await browser.close()
  }
}

/** A batch as one file: the length of the numbers, the numbers, the texts. */
export function packBatch({ numbers, texts }) {
  const length = Buffer.alloc(4)
  length.writeUInt32LE(numbers.length)
  return Buffer.concat([length, numbers, Buffer.from(texts)])
}

/** The change batch that a renderer would send for a first mount of `nodes`. */
export function mountBatch(nodes) {
  const batch = new ChangeBatch()
  for (const node of nodes) {
    if (node.text !== undefined) batch.createText(node.id, node.text)
    else {
      batch.createElement(node.id, node.tag)
      for (const [name, value] of Object.entries(node.attributes)) batch.setAttribute(node.id, name, value)
    }
    if (node.parent) batch.insert(node.id, node.parent)
  }
  batch.setRoot(1)
  return packBatch(batch.take())
}

const ADDON = path.join(packageRoot, 'addon/vuegodot_css')
const LIBRARIES = {
  darwin: ['macos', 'libvuegodot_css.macos.template_release.dylib'],
  win32: ['windows', 'libvuegodot_css.windows.template_release.x86_64.dll'],
  linux: ['linux', 'libvuegodot_css.linux.template_release.x86_64.so'],
}

/**
 * A Godot project that loads the built release library. With `shipped` it has the add-on as an app installs it, whose
 * `.gdextension` gives an editor the debug library.
 */
export function godotProject({ shipped = false } = {}) {
  const project = path.join(artifacts, shipped ? 'project-shipped' : 'project')
  const [platform, name] = LIBRARIES[process.platform] ?? assert.fail(`There is no library for ${process.platform}`)
  // Godot reads a backslash in a string as an escape.
  const library = path.join(ADDON, 'bin', name).replaceAll('\\', '/')
  if (!fs.existsSync(library)) throw new Error('Run `npm run build:native --workspace=packages/css` first')
  fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
  fs.writeFileSync(path.join(project, 'project.godot'), 'config_version=5\n[application]\nconfig/name="css harness"\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n')
  if (shipped) {
    fs.cpSync(ADDON, path.join(project, 'addons/vuegodot_css'), { recursive: true })
  } else {
    fs.writeFileSync(
      path.join(project, 'css.gdextension'),
      `[configuration]\nentry_symbol = "vuegodot_css_library_init"\ncompatibility_minimum = "4.8"\n[libraries]\n${platform} = "${library}"\n`,
    )
  }
  fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), `res://${shipped ? 'addons/vuegodot_css/vuegodot_css' : 'css'}.gdextension\n`)
  fs.copyFileSync(path.join(packageRoot, 'scripts/harness.gd'), path.join(project, 'harness.gd'))
  return project
}

/**
 * Runs the harness and returns its JSON answer. `draw` renders pictures, without a window on a Mac. `count` adds the
 * `instructions` of the whole process, on a Mac only: they are nearly the same in each run, also on a busy computer.
 */
export function runGodot(job, { draw = false, shipped = false, count = false, timeout = 90_000 } = {}) {
  const godot = process.env.GODOT_BIN
  if (!godot) throw new Error('Set GODOT_BIN to a Godot 4.8 or later binary')
  const project = godotProject({ shipped })
  const base = path.join(artifacts, `${job.name}.${job.mode}`)
  const jobFile = `${base}.job.json`
  const outFile = `${base}.out.json`
  fs.rmSync(outFile, { force: true })
  fs.writeFileSync(jobFile, JSON.stringify({ ...job, out: outFile }))
  // ANGLE draws with Direct3D, also on a computer without an OpenGL driver.
  const drawing = ['--disable-vsync', ...(process.platform === 'win32' ? ['--rendering-driver', 'opengl3_angle'] : [])]
  const args = ['--path', project, '--audio-driver', 'Dummy', ...(draw ? drawing : ['--headless']), '--script', 'res://harness.gd', '--', jobFile]
  const command = draw ? windowless(godot, args, job.viewport) : count ? ['/usr/bin/time', ['-l', godot, ...args]] : [godot, args]
  const result = spawnSync(...command, { encoding: 'utf8', timeout })
  if (!fs.existsSync(outFile)) {
    throw new Error(`Godot gave no answer (${result.status ?? result.signal})\n${result.stdout}\n${result.stderr}`)
  }
  // A virtual display (Xvfb) has no V-Sync to turn off.
  const noise = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).filter((l) => /ERROR|WARNING|SCRIPT/.test(l) && !l.includes('Could not set V-Sync mode'))
  const answer = JSON.parse(fs.readFileSync(outFile, 'utf8'))
  if (!Object.keys(answer).length) throw new Error(`The harness failed\n${noise.slice(0, 10).join('\n')}`)
  const instructions = Number(/(\d+)\s+instructions retired/.exec(result.stderr)?.[1])
  return { ...answer, ...(count && { instructions }), log: noise }
}

/** Copies files into a folder of a project that is exported, and gives their names there. */
export function fileCopier(folder) {
  fs.mkdirSync(folder, { recursive: true })
  return (file) => {
    // Godot would import a font file and leave the original out, so every file gets a neutral name.
    const target = `${path.basename(file)}.bin`
    fs.copyFileSync(file, path.join(folder, target))
    return target
  }
}

/** The job of an exported app, with its files copied by `inside`. */
export function installedJob({ fonts, ua, table, batch, pictures, ...job }, inside) {
  return {
    ...job,
    fonts: fonts.map((font) => ({ ...font, file: inside(font.file) })),
    ua: inside(ua),
    table: inside(table),
    batch: inside(batch),
    pictures: pictures.map((picture) => ({ ...picture, file: inside(picture.file) })),
  }
}

/** Compiles one page and writes everything the harness needs. */
export async function preparePage(name, { css, html, extraClasses, viewport = [412, 915], ratio = 1, fonts = [], play } = {}) {
  fs.mkdirSync(artifacts, { recursive: true })
  const source = html ?? fixtureHtml(name)
  const loaded = [FONT, ...(EXTRA_FONTS[name] ?? []), ...fonts]
  const sheet = css ?? (await tailwind(source, extraClasses)) + (EXTRA_CSS[name] ?? '')
  const compiled = compileCss(sheet)
  const ua = compileCss(fs.readFileSync(path.join(packageRoot, 'src/ua.css'), 'utf8'))
  const chrome = await readInChrome(pageDocument(source, sheet, loaded), { width: viewport[0], height: viewport[1], ratio, play })
  const file = (suffix, data) => {
    const target = path.join(artifacts, `${name}.${suffix}`)
    fs.writeFileSync(target, data)
    return target
  }
  file('chrome.png', chrome.screenshot)
  const pictures = chrome.nodes
    .filter((node) => node.tag === 'img' && node.attributes.src?.startsWith(PNG_URL))
    .map((node) => ({ id: node.id, file: file(`${node.id}.png`, Buffer.from(node.attributes.src.slice(PNG_URL.length), 'base64')) }))
  return {
    chrome,
    compiled,
    cssBytes: sheet.length,
    css: sheet,
    job: {
      name,
      viewport,
      ratio,
      fonts: loaded,
      ua: file('ua.vgcss', ua.table),
      table: file('app.vgcss', compiled.table),
      batch: file('mount.bin', mountBatch(chrome.nodes)),
      pictures,
      ids: chrome.nodes.length,
      scrolls: chrome.nodes.flatMap(({ id, attributes }) => (attributes?.['data-scroll-top'] ? [[id, Number(attributes['data-scroll-top'])]] : [])),
    },
  }
}

/** A list of cards whose pictures are hidden by a blur, and steps that change them. The harness makes the pictures. */
export async function blurPage(cards = 12, texture = [960, 1280]) {
  const [hidden, shown] = ['size-full object-cover scale-110 blur-xl', 'size-full object-cover']
  const html = `<main class="grid grid-cols-2 gap-4 p-4">${`<div class="overflow-hidden rounded-box border border-base-300 h-60"><img class="${hidden}"></div>`.repeat(cards)}</main>`
  const page = await preparePage('blur-cards', { html, extraClasses: ['grid-cols-3', 'blur-md'] })
  const { nodes } = page.chrome
  const pictures = nodes.filter((node) => node.tag === 'img').map((node) => node.id)
  const grid = nodes.find((node) => node.tag === 'main')
  const step = (name, write) => {
    const batch = new ChangeBatch()
    write(batch)
    return { name, data: packBatch(batch.take()).toString('base64') }
  }
  const classes = (value) => (batch) => pictures.forEach((id) => batch.setAttribute(id, 'class', value))
  return {
    ...page.job,
    mode: 'blur',
    cards: pictures,
    texture,
    steps: [
      { name: 'mount' },
      step('other size', (batch) => batch.setAttribute(grid.id, 'class', 'grid grid-cols-3 gap-4 p-4')),
      step('show', classes(shown)),
      step('hide', classes(hidden)),
      step('other blur', classes(`${shown} blur-md`)),
    ],
  }
}
