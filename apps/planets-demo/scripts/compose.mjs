// Puts the pictures of the four systems (record.mjs) into the animated picture of the root README.
//
//   node scripts/compose.mjs [file.gif]
//
// It needs ffmpeg, and Chrome for the frame around the pictures: CHROME_BIN names it. The title bars of the two windows
// come from the photograph of the screen that record.mjs takes on Windows and macOS.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../../../scripts/smoke-utils.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const frames = path.join(project, 'build/frames')
const target = path.resolve(process.argv[2] ?? path.join(project, '../../intro-medias/demo.gif'))
const chrome = process.env.CHROME_BIN ?? 'google-chrome'

/** Hundredths of a second for one picture of the GIF: about the time that it has in the app. */
const DELAY = 8
const SPEED = 100 / DELAY
const SCALE = 1
const at = (value) => Math.round(value * SCALE)

const PAGE = { width: 1540, height: 972, color: '#cdd7f0' }
const WINDOW = { width: 640, height: 390 }
/** The title bar is `bar` units high, and ends at y = 80 in the photograph. */
const windows = [
  { system: 'windows', label: 'Windows', x: 36, y: 58, bar: 30, radius: 1 },
  { system: 'macos', label: 'macOS', x: 36, y: 522, bar: 32, radius: 16 },
]
/** The place of the app without its title bar in the photograph: record.mjs opens the window there. */
const PHOTO = { x: 80, y: 80 }
const EDGE = 11
const phones = [
  { system: 'android', label: 'Android', x: 724, y: 71, width: 372, height: 827, radius: 38, camera: { width: 22, height: 22, y: 14 } },
  { system: 'ios', label: 'iOS', x: 1132, y: 80, width: 372, height: 809, radius: 54, camera: { width: 108, height: 32, y: 12 } },
]
const holes = [
  ...windows.map(({ system, x, y, bar }) => ({ system, x, y: y + bar, ...WINDOW })),
  ...phones.map(({ system, x, y, width, height }) => ({ system, x, y, width, height })),
]

const box = ({ x, y, width, height }) => `left:${at(x)}px;top:${at(y)}px;width:${at(width)}px;height:${at(height)}px`
const label = (text, x, y, width) => `<b style="left:${at(x)}px;top:${at(y)}px;width:${at(width)}px">${text}</b>`

/** The page around the pictures. The pictures shine through where it has holes. */
function page() {
  const cut = [
    ...windows.map(({ x, y, bar, radius }) => `<rect x="${at(x)}" y="${at(y)}" width="${at(WINDOW.width)}" height="${at(WINDOW.height + bar)}" rx="${at(radius)}"/>`),
    ...phones.map(({ x, y, width, height, radius }) => `<rect x="${at(x)}" y="${at(y)}" width="${at(width)}" height="${at(height)}" rx="${at(radius)}"/>`),
  ].join('')
  const bodies = phones
    .map(({ x, y, width, height, radius }) => `<rect x="${at(x - EDGE)}" y="${at(y - EDGE)}" width="${at(width + EDGE * 2)}" height="${at(height + EDGE * 2)}" rx="${at(radius + EDGE)}" fill="#1b2136"/>`)
    .join('')
  const bars = windows
    .map(({ system, x, y, bar, radius }) => {
      const photo = fs.readFileSync(path.join(frames, system, 'screen.png'), 'base64')
      const image = `<img src="data:image/png;base64,${photo}" style="left:0;top:0;transform-origin:0 0;transform:scale(${SCALE}) translate(${-PHOTO.x}px,${bar - PHOTO.y}px)">`
      return `<div style="${box({ x, y, width: WINDOW.width, height: bar })};border-radius:${at(radius)}px ${at(radius)}px 0 0">${image}</div>`
    })
    .join('')
  const cameras = phones
    .map(({ x, y, width, camera }) => `<i style="${box({ ...camera, x: x + (width - camera.width) / 2, y: y + camera.y })};border-radius:99px"></i>`)
    .join('')
  return `<!doctype html><style>
*{margin:0;box-sizing:border-box}body{width:${at(PAGE.width)}px;height:${at(PAGE.height)}px;position:relative;overflow:hidden}
svg,img,b,i,div{position:absolute}div{overflow:hidden}i{background:#05070d}
b{font:600 ${at(18)}px/1 -apple-system,"Segoe UI",Inter,sans-serif;color:#3c486f;text-align:center}
</style>
<svg width="${at(PAGE.width)}" height="${at(PAGE.height)}"><mask id="m"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${cut}</g></mask><g mask="url(#m)"><rect width="100%" height="100%" fill="${PAGE.color}"/>${bodies}</g></svg>
${bars}${cameras}
${windows.map(({ label: text, x, y }) => label(text, x, y - 28, WINDOW.width)).join('')}
${phones.map(({ label: text, x, width }) => label(text, x, 32, width)).join('')}`
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-compose-'))
try {
  const html = path.join(work, 'page.html')
  const cover = path.join(work, 'cover.png')
  fs.writeFileSync(html, page())
  run(chrome, [
    '--headless',
    '--hide-scrollbars',
    '--default-background-color=00000000',
    `--user-data-dir=${path.join(work, 'chrome')}`,
    `--window-size=${at(PAGE.width)},${at(PAGE.height)}`,
    `--screenshot=${cover}`,
    `file://${html}`,
  ], { timeout: 60_000 })
  const inputs = holes.flatMap(({ system }) => ['-framerate', String(SPEED), '-i', path.join(frames, system, 'f%08d.png')])
  const size = `${at(PAGE.width)}x${at(PAGE.height)}`
  const filter = [
    ...holes.map(({ width, height }, index) => `[${index}:v]scale=${at(width)}:${at(height)}:flags=area,format=gbrp[p${index}]`),
    `color=${PAGE.color}:s=${size}:r=${SPEED},format=gbrp[b0]`,
    ...holes.map(({ x, y }, index) => `[b${index}][p${index}]overlay=${at(x)}:${at(y)}:format=gbrp:shortest=1[b${index + 1}]`),
    `[b${holes.length}][${holes.length}:v]overlay=0:0:format=gbrp,split[one][two]`,
    `[one]palettegen=max_colors=255:stats_mode=full[colors]`,
    `[two][colors]paletteuse=dither=none:diff_mode=rectangle`,
  ].join(';')
  run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-i', cover, '-filter_complex', filter, '-loop', '0', target], { timeout: 300_000 })
  console.log(`[compose] ${target}: ${size}, ${(fs.statSync(target).size / 1e6).toFixed(1)} MB`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
