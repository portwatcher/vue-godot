// Compiles the tables that the Rust tests load: fixtures/cascade.css, fixtures/counters.css, fixtures/scrollbars.css, the user-agent sheet, and an app with Tailwind and
// daisyUI for the random test, together with its class names.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCss } from '../dist/compiler/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tests = path.join(root, 'native/core/tests')
const compileFile = (file) => compileCss(fs.readFileSync(path.join(root, file), 'utf8')).table
export const cascadeTable = path.join(tests, 'cascade.vgcss')
export const buildCascadeTable = () => compileFile('fixtures/cascade.css')

/** Classes that no fixture page has: states, movement, containers and components. */
const EXTRA = `
  btn btn-primary btn-outline card card-body modal modal-open modal-box drawer drawer-toggle drawer-side drawer-open collapse
  collapse-title collapse-content tabs tab tab-active toggle checkbox radio range input textarea select file-input join join-item
  badge alert loading loading-spinner skeleton progress menu navbar dropdown dropdown-content dropdown-open tooltip chat chat-bubble
  avatar indicator stack steps step swap swap-on swap-off carousel carousel-item divider hero label fieldset fieldset-legend
  animate-spin animate-ping animate-pulse animate-bounce transition-all transition-colors duration-300 delay-75 ease-in-out
  hover:bg-red-500 active:scale-95 focus:ring-2 focus-visible:outline-2 disabled:opacity-50 group group-hover:underline peer
  peer-checked:bg-blue-500 has-[:checked]:p-4 has-[+_.badge]:m-2 group-has-[.badge]:w-8 empty:hidden first:pt-0 last:pb-0 odd:p-1
  @container @xs:flex @md:grid sticky top-0 fixed absolute relative inset-0 inset-x-4 bottom-0 z-10 -z-10 overflow-auto
  overflow-hidden overflow-x-scroll overscroll-contain line-clamp-2 truncate whitespace-pre-wrap break-all text-balance grid
  grid-cols-3 grid-cols-[1fr_auto] col-span-2 grid-rows-2 gap-4 flex flex-col flex-wrap grow shrink-0 basis-1/2 order-first inline
  inline-block inline-flex contents hidden space-y-4 divide-y dark:bg-black md:flex max-md:hidden aspect-video aspect-square w-1/2
  w-full h-full h-screen min-h-0 max-w-xs w-fit min-w-max w-[calc(100%-2rem)] size-6 p-4 px-2 m-auto -mt-2 mx-auto rounded-full
  rounded-xl border-2 shadow-lg blur-sm backdrop-blur bg-gradient-to-r from-red-500 via-transparent to-blue-500 translate-x-1/2
  -translate-y-full rotate-45 scale-150 opacity-0 opacity-50 invisible pointer-events-none select-none touch-pan-y uppercase
  before:content-['x'] after:absolute after:content-[''] text-xs text-4xl leading-none tracking-wide font-bold italic`

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { tailwind } = await import('./lib.mjs')
  const pages = fs.readdirSync(path.join(root, 'fixtures')).filter((name) => name.endsWith('.html')).sort()
  const html = pages.map((name) => fs.readFileSync(path.join(root, 'fixtures', name), 'utf8')).join('\n')
  const used = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/))
  const classes = [...new Set([...used, ...EXTRA.trim().split(/\s+/)])].filter(Boolean).sort()
  fs.writeFileSync(cascadeTable, buildCascadeTable())
  for (const name of ['counters', 'scrollbars']) fs.writeFileSync(path.join(tests, `${name}.vgcss`), compileFile(`fixtures/${name}.css`))
  fs.writeFileSync(path.join(tests, 'ua.vgcss'), compileFile('src/ua.css'))
  fs.writeFileSync(path.join(tests, 'app.vgcss'), compileCss(await tailwind('', classes)).table)
  fs.writeFileSync(path.join(tests, 'app.classes.txt'), `${classes.join('\n')}\n`)
}
