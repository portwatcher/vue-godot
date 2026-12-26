// Builds what `bench-rivals.mjs` runs: the list page as an app of NSH and as one of PocketJS, and the two libraries that
// are loaded into them. It downloads nothing. `test/fixtures/rival-bench/README.md` says what has to be in RIVALS_HOME.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FONT } from '../packages/css/scripts/lib.mjs'
import { fixture as race, root, run, VIEWPORT } from './bench-webview-build.mjs'

const fixture = path.join(root, 'test/fixtures/rival-bench')
const home =
  process.env.RIVALS_HOME ?? path.join(os.homedir(), '.cache/rival-bench')
const pocket = path.join(home, 'pocketjs')
const toolchain = '1.98.1-aarch64-apple-darwin'
export const work = path.join(home, 'work')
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
  RUSTUP_HOME: path.join(home, 'rustup'),
  CARGO_NET_OFFLINE: 'true',
  // Without it NSH downloads the same linker as a component of its own.
  NSH_LLD: path.join(
    home,
    `rustup/toolchains/${toolchain}/lib/rustlib/aarch64-apple-darwin/bin/rust-lld`,
  ),
  PATH: [
    path.join(home, 'bun'),
    path.join(home, `rustup/toolchains/${toolchain}/bin`),
    process.env.PATH,
  ].join(':'),
}

/** The page with the parts that both rivals share. */
function copyPage(name, target) {
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(path.join(fixture, name), target, { recursive: true })
  fs.cpSync(path.join(fixture, 'shared'), path.join(target, 'shared'), {
    recursive: true,
  })
  fs.copyFileSync(
    path.join(root, 'packages/dom/bench/rows.ts'),
    path.join(target, 'shared/rows.ts'),
  )
}

const app = (lazy) => path.join(work, lazy ? 'nsh-lazy' : 'nsh')
const packed = path.join(work, 'pocketjs')

/** How each one is started, and the folder that a user would get. */
export const rivals = {
  nsh: () => nsh(false),
  // The same rows in the scroll view of NSH, which makes only those near the visible part.
  'nsh-lazy': () => nsh(true),
  pocketjs: () => {
    const folder = path.join(packed, 'application')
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
    }
  },
}
function nsh(lazy) {
  const bundle = path.join(app(lazy), 'out/rival.app')
  return {
    size: bundle,
    command: path.join(bundle, 'Contents/MacOS/rival'),
    args: [],
    env: {},
  }
}

function buildNsh(lazy) {
  const folder = app(lazy)
  copyPage('nsh', folder)
  fs.writeFileSync(
    path.join(folder, 'shared/case.ts'),
    `export const LAZY: boolean = ${lazy}\n`,
  )
  fs.copyFileSync(FONT.file, path.join(folder, 'inter.woff2'))
  run(
    process.env.NSH_BIN ?? path.join(home, 'nsh/bin/nsh'),
    ['package', folder, '--target', 'macos', '--out', path.join(folder, 'out')],
    { env, cwd: folder },
  )
  // Without the hardened runtime, so that the libraries can be loaded.
  execFileSync(
    'codesign',
    ['--force', '--deep', '--sign', '-', nsh(lazy).size],
    { stdio: 'ignore' },
  )
}

function buildPocket() {
  const page = path.join(pocket, 'apps/rival')
  copyPage('pocketjs', page)
  const config = path.join(page, 'pocket.host.config.ts')
  run(
    'nice',
    [
      ...['bun', 'tools/pocket.ts', 'build', '--config', config],
      ...['--target', 'macos-widget', '--out', packed],
    ],
    { env, cwd: pocket, timeout: 1_800_000 },
  )
}

export function buildRivals(names) {
  fs.mkdirSync(work, { recursive: true })
  const clang = (target, ...args) =>
    execFileSync('clang', ['-O2', '-o', target, ...args], { stdio: 'inherit' })
  const library = ['-dynamiclib', '-framework', 'AppKit']
  clang(usageTool, path.join(race, 'usage.c'))
  clang(
    quiet,
    ...library,
    '-framework',
    'Carbon',
    path.join(race, 'godot/quiet.m'),
  )
  clang(
    meter,
    '-fobjc-arc',
    ...library,
    '-framework',
    'QuartzCore',
    path.join(fixture, 'meter.m'),
  )
  if (names.includes('nsh')) buildNsh(false)
  if (names.includes('nsh-lazy')) buildNsh(true)
  if (names.includes('pocketjs')) buildPocket()
}
