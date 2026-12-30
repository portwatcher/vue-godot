// Pages on 3D screens, on the real engine. Without a display: input, keys, lists, sizes and when a picture is drawn.
// Needs what `bench.mjs` needs.
//
//   node scripts/screens.mjs
//   node scripts/screens.mjs --pictures [forward_plus|mobile|gl_compatibility ...]
//
// `--pictures` draws with the renderers of Godot and looks at the pixels. It opens no window on a Mac; elsewhere it needs
// a display. PICTURES=<directory> keeps the pictures.
// EXPORTED=1 runs the first one as a release app of this Mac, and ANDROID_SERIAL=<device> both as one for Android.
import fs from 'node:fs'
import path from 'node:path'
import { compileCss } from '../../css/dist/compiler/index.js'
import { FONT } from '../../css/scripts/lib.mjs'
import { RENDERERS, runSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { artifacts, root } from './lib.mjs'

const { ANDROID_SERIAL, EXPORTED, GODOT_BIN, GODOT_JS_RUNTIME, CSS_ADDON = path.resolve(root, '../css/addon/vuegodot_css') } = process.env
if (!GODOT_BIN || !GODOT_JS_RUNTIME) throw new Error('Set GODOT_BIN and GODOT_JS_RUNTIME')
process.env.GODOT_JS_RUNTIME_ADDON ??= GODOT_JS_RUNTIME

const folder = path.join(artifacts, 'screens')
fs.mkdirSync(folder, { recursive: true })
const compiled = (name, source) => {
  const file = path.join(folder, `${name}.vgcss`)
  fs.writeFileSync(file, compileCss(fs.readFileSync(source, 'utf8')).table)
  return file
}
const suites = path.join(root, 'test/runtime')
// In the project, because a release app sees nothing of this computer. Godot would import a file that has the name of a font.
const files = {
  'dist/font.bin': FONT.file,
  'dist/ua.vgcss': compiled('ua', path.resolve(root, '../css/src/ua.css')),
  'dist/page.vgcss': compiled('page', path.join(suites, 'page-screen-3d.css')),
  'video.ogv': path.resolve(root, '../../apps/html-demo/assets/demo-video.ogv'),
}
const job = { font: { ...FONT, file: 'res://dist/font.bin' }, ua: 'res://dist/ua.vgcss', table: 'res://dist/page.vgcss' }
const run = (suite, renderer) =>
  runSuite(GODOT_BIN, path.join(suites, suite), {
    addons: [CSS_ADDON],
    renderer,
    godotArguments: renderer ? ['--rendering-method', renderer] : [],
    env: { PAGE_JOB: JSON.stringify(job), RENDERER: renderer ?? '' },
    files,
    // A renderer without a graphics card is slow.
    timeout: 300_000,
    isExported: EXPORTED === '1',
    ...(ANDROID_SERIAL && { android: {} }),
  })
const draw = async (renderer) => (await run('page-screen-3d-picture.ts', renderer)) && (await run('page-screen-3d-changes.ts', renderer))

const [option, ...wanted] = process.argv.slice(2)
let results
if (option !== '--pictures') results = [await run('page-screen-3d.ts')]
else if (ANDROID_SERIAL) results = [await draw(wanted[0] ?? 'gl_compatibility')]
else results = await Promise.all((wanted.length ? wanted : RENDERERS).map(draw))
if (results.includes(false)) process.exitCode = 1
