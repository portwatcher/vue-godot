// Builds what `bench-rivals.mjs` runs: the list page as an app of NSH and as one of PocketJS, and the two libraries that
// are loaded into them. It downloads nothing. `test/fixtures/rival-bench/README.md` says what has to be in RIVALS_HOME.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FONT } from '../packages/css/scripts/lib.mjs'
import {
  fixture as race,
  QUIET,
  root,
  run,
  VIEWPORT,
} from './bench-webview-build.mjs'

const fixture = path.join(root, 'test/fixtures/rival-bench')
const home =
  process.env.RIVALS_HOME ?? path.join(os.homedir(), '.cache/rival-bench')
const pocket = path.join(home, 'pocketjs')
const rust = path.join(home, 'rust')
/** `bench-rivals.mjs --short` sets it: other apps with a short plan, in a folder of their own. */
const short = process.env.RIVAL_SHORT === '1'
export const work = path.join(home, short ? 'short' : 'work')
export const [usageTool, quiet, meter] = [
  'usage',
  'quiet.dylib',
  'meter.dylib',
].map((name) => path.join(work, name))

/** All tools keep their files in the folder of the comparison, and find no others. */
const env = {
  ...process.env,
  HOME: path.join(home, 'home'),
  BUN_INSTALL: path.join(home, 'bun-install'),
  CARGO_HOME: path.join(home, 'cargo'),
  CARGO_NET_OFFLINE: 'true',
  // Without it NSH downloads the same linker as a component of its own.
  NSH_LLD: path.join(rust, 'lib/rustlib/aarch64-apple-darwin/bin/rust-lld'),
  PATH: [
    path.join(work, 'bin'),
    path.join(home, 'bun'),
    path.join(rust, 'bin'),
    process.env.PATH,
  ].join(':'),
}

/** The page with the parts that both rivals share, and the case that it shows. */
function copyPage(name, target, kind) {
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(path.join(fixture, name), target, { recursive: true })
  fs.cpSync(path.join(fixture, 'shared'), path.join(target, 'shared'), {
    recursive: true,
  })
  fs.copyFileSync(
    path.join(root, 'packages/dom/bench/rows.ts'),
    path.join(target, 'shared/rows.ts'),
  )
  fs.writeFileSync(
    path.join(target, 'shared/case.ts'),
    `export const CASE: string = '${kind}'\nexport const SHORT: boolean = ${short}\n`,
  )
}

/** All pages use one folder, so that the core compiles once. */
const packed = path.join(home, 'work/pocketjs-build')

/** The list in a plain view with all rows, in the scroll view of NSH and in its recycling `List`. */
const NSH_CASES = { nsh: 'all', 'nsh-lazy': 'scroll', 'nsh-list': 'list' }

/** The page with its mode for Vue Vapor, with Solid, its default, and with the list that it has for Solid only. */
const POCKET_PAGES = {
  pocketjs: 'vue',
  'pocketjs-solid': 'solid',
  'pocketjs-list': 'solid list',
}

/** How each one is started, and the folder that a user would get. */
export const rivals = {
  ...Object.fromEntries(
    Object.keys(NSH_CASES).map((name) => [name, () => nsh(name)]),
  ),
  ...Object.fromEntries(
    Object.keys(POCKET_PAGES).map((name) => [name, () => pocketjs(name)]),
  ),
}
function pocketjs(name) {
  const folder = path.join(work, name, 'application')
  return {
    size: folder,
    // Not the script `run` beside it: macOS takes DYLD_INSERT_LIBRARIES away from every shell.
    command: path.join(folder, 'pocket-widget'),
    args: [
      ...['--app', 'rival-main'],
      ...['--width', String(VIEWPORT[0]), '--height', String(VIEWPORT[1])],
      ...['--density', '2'],
      // The host is a note. Without this its file is in the home folder.
      ...['--file', path.join(work, 'note.md')],
    ],
    env: { POCKETJS_DIST: folder },
    // Its pictures come from the GPU, which the meter cannot read. The app draws the state after so many turns without
    // a window. These are the turns in which `plan.ts` has just done each step of the cold round, and chosen one row.
    pictures: {
      mount: 40,
      theme: 50,
      texts: 53,
      reverse: 56,
      unmount: 59,
      class: 1187,
    },
  }
}
function nsh(name) {
  const bundle = path.join(work, name, 'out/rival.app')
  return {
    size: bundle,
    command: path.join(bundle, 'Contents/MacOS/rival'),
    args: [],
    env: {},
  }
}

function buildNsh(name) {
  const folder = path.join(work, name)
  // The linker looks for its library beside itself, and the toolchain has it two folders higher.
  const library = path.join(
    rust,
    'lib/rustlib/aarch64-apple-darwin/lib/libLLVM.dylib',
  )
  if (!fs.existsSync(library)) fs.symlinkSync('../../../libLLVM.dylib', library)
  copyPage('nsh', folder, NSH_CASES[name])
  fs.copyFileSync(FONT.file, path.join(folder, 'inter.woff2'))
  run(
    process.env.NSH_BIN ?? path.join(home, 'nsh/nsh/bin/nsh'),
    ['package', folder, '--target', 'macos', '--out', path.join(folder, 'out')],
    { env, cwd: folder },
  )
  // Without the hardened runtime, so that the libraries can be loaded.
  execFileSync(
    'codesign',
    ['--force', '--deep', '--sign', '-', nsh(name).size],
    { stdio: 'ignore' },
  )
}

function buildPocket(name) {
  const page = path.join(pocket, 'apps/rival')
  copyPage('pocketjs', page, POCKET_PAGES[name])
  const config = path.join(page, 'pocket.host.config.ts')
  // PocketJS asks for `cargo +1.98.1`, which only rustup understands. There is one toolchain here, and it is that one.
  const cargo = path.join(work, 'bin/cargo')
  fs.mkdirSync(path.dirname(cargo), { recursive: true })
  fs.writeFileSync(
    cargo,
    `#!/bin/sh\ncase "$1" in +*) shift ;; esac\nexec '${path.join(rust, 'bin/cargo')}' "$@"\n`,
    { mode: 0o755 },
  )
  run(
    'nice',
    [
      ...['bun', 'tools/pocket.ts', 'build', '--config', config],
      ...['--target', 'macos-widget', '--out', packed],
    ],
    {
      env: { ...env, RIVAL_PAGE: POCKET_PAGES[name] },
      cwd: pocket,
      timeout: 1_800_000,
    },
  )
  const { size } = pocketjs(name)
  fs.rmSync(size, { recursive: true, force: true })
  fs.cpSync(path.join(packed, 'application'), size, { recursive: true })
}

export function buildRivals(names) {
  fs.mkdirSync(work, { recursive: true })
  const clang = (target, ...args) =>
    execFileSync('clang', ['-O2', '-o', target, ...args], { stdio: 'inherit' })
  clang(usageTool, path.join(race, 'usage.c'))
  // Without the count for the script of Godot: NSH asks for its process so often that this alone is a part of its work.
  // `quiet.m` then stands before `getppid`, which nobody asks for.
  clang(
    quiet,
    '-Dgetpid=getppid',
    ...['AppKit', 'Carbon', 'Metal'].flatMap((name) => ['-framework', name]),
    '-dynamiclib',
    ...QUIET.map((name) => path.join(race, name)),
  )
  clang(
    meter,
    '-fobjc-arc',
    ...['-dynamiclib', '-framework', 'AppKit', '-framework', 'QuartzCore'],
    path.join(fixture, 'meter.m'),
  )
  for (const name of names) if (NSH_CASES[name]) buildNsh(name)
  for (const name of names) if (POCKET_PAGES[name]) buildPocket(name)
}
