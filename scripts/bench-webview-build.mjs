// Builds everything that `bench-webview.mjs` and `bench-webview-android.mjs` run: one page bundle and one style
// sheet for all engines, and the hosts around them.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build as esbuild } from 'esbuild'
import { build } from 'vite'
import { compileCss } from '../packages/css/dist/compiler/index.js'
import { FONT, tailwind } from '../packages/css/scripts/lib.mjs'
import { compileBytecode } from '../packages/runtime-tscn/dist/bytecode.js'

export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
export const fixture = path.join(root, 'test/fixtures/webview-race')
export const artifacts = path.join(fixture, '.artifacts')
export const site = path.join(artifacts, 'site')
export const APP = 'org.vuegodot.race'
export const VIEWPORT = [412, 915]

const pages = [
  'packages/dom/bench/page.vue',
  'packages/dom/bench/phone.vue',
  'test/fixtures/webview-race/page/Mixed.vue',
]

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    timeout: 600_000,
    ...options,
  })
  if (result.status !== 0)
    throw new Error(
      `${path.basename(command)} ${args[0]} failed (${result.status ?? result.signal})\n${result.stdout}\n${result.stderr}`,
    )
  return result.stdout
}

/**
 * A checkout whose `packages/dom` can run Vapor and that has Vue 3.6 as `vue-vapor`: this one, or the one that
 * VAPOR_CHECKOUT names.
 */
function vaporCheckout() {
  const found = [process.env.VAPOR_CHECKOUT, root].find(
    (folder) =>
      folder &&
      ['packages/dom/dist/vapor.js', 'node_modules/vue-vapor'].every((file) =>
        fs.existsSync(path.join(folder, file)),
      ),
  )
  if (!found)
    throw new Error(
      'Vapor needs `vue-vapor` and the build of `packages/dom`. Set VAPOR_CHECKOUT to a checkout that has both',
    )
  return found
}

/** One bundle of the page, with the virtual DOM of the installed Vue or with Vapor. */
async function buildPage(vapor) {
  const name = vapor ? 'page-vapor.js' : 'page.js'
  const alias = {
    'race-app': path.join(fixture, `page/${vapor ? 'vapor' : 'vdom'}.ts`),
  }
  let compiler
  if (vapor) {
    const checkout = vaporCheckout()
    const { vaporCompiler } = await import(
      path.join(checkout, 'packages/dom/dist/vapor.js')
    )
    const packages = path.join(checkout, 'node_modules/vue-vapor')
    compiler = vaporCompiler(
      createRequire(import.meta.url)(`${packages}/compiler-sfc`),
      {
        onSkip: (file, reason) => {
          throw new Error(`${file} is no Vapor component: ${reason}`)
        },
      },
    )
    alias.vue = path.join(packages, 'dist/vue.runtime.esm-bundler.js')
  }
  await build({
    configFile: false,
    root: fixture,
    logLevel: 'warn',
    publicDir: false,
    plugins: [vue({ features: { optionsAPI: false }, compiler })],
    resolve: { alias },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: site,
      emptyOutDir: false,
      target: 'es2022',
      minify: 'esbuild',
      lib: {
        entry: path.join(fixture, 'page/main.ts'),
        formats: ['iife'],
        name: 'race',
        fileName: () => name,
      },
    },
  })
  // godot-js-runtime decides by the first line how it loads the file. For a browser it is a comment.
  const file = path.join(site, name)
  fs.writeFileSync(
    file,
    `/*! godot-js-runtime:format=commonjs */\n${fs.readFileSync(file, 'utf8')}`,
  )
}

/** The web page: `index.html`, `page.js`, `app.css` and the font. With `vapor` also `vapor.html` and its bundle. */
export async function buildSite({ vapor = false } = {}) {
  fs.rmSync(site, { recursive: true, force: true })
  await buildPage(false)
  if (vapor) await buildPage(true)
  const source = pages
    .map((page) => fs.readFileSync(path.join(root, page), 'utf8'))
    .join('\n')
  // daisyUI lays a picture of noise over buttons and badges. Its size is 0 in these themes, but WebKit draws it anyway, with
  // an SVG filter: 15 ms for each picture of the list. No other engine does. Without it the numbers are about the engines.
  const css = `${await tailwind(source, ['opacity-60', 'badge-ghost', 'badge-primary'])}\n:root:root { --fx-noise: none; }\n`
  fs.writeFileSync(path.join(site, 'app.css'), css)
  fs.copyFileSync(FONT.file, path.join(site, 'inter.woff2'))
  for (const [html, script] of [
    ['index.html', 'page.js'],
    ...(vapor ? [['vapor.html', 'page-vapor.js']] : []),
  ])
    fs.writeFileSync(
      path.join(site, html),
      `<!doctype html>
<html data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<link rel="preload" href="inter.woff2" as="font" type="font/woff2" crossorigin>
<style>@font-face{font-family:'${FONT.family}';font-weight:100 900;src:url(inter.woff2) format('woff2-variations')}</style>
<link rel="stylesheet" href="app.css">
</head>
<body><script src="${script}"></script></body>
</html>
`,
    )
  return { css }
}

const PRESETS = {
  macos: `[preset.0]
name="macOS"
platform="macOS"
runnable=true
export_filter="all_resources"
include_filter="dist/*,race/*"
exclude_filter=""
export_path=""
script_export_mode=2
[preset.0.options]
export/distribution_type=1
binary_format/architecture="arm64"
application/bundle_identifier="${APP}"
codesign/codesign=1
notarization/notarization=0
`,
  android: `[preset.0]
name="Android"
platform="Android"
runnable=true
export_filter="all_resources"
include_filter="dist/*,race/*"
exclude_filter=""
export_path=""
script_export_mode=2
[preset.0.options]
gradle_build/use_gradle_build=false
architectures/armeabi-v7a=false
architectures/arm64-v8a=true
architectures/x86=false
architectures/x86_64=false
package/unique_name="${APP}"
package/name="vue-godot race"
package/signed=true
permissions/internet=true
`,
}

/** Takes `packages/dom` from another checkout, and all that it imports from this one. */
const domOf = (checkout) => ({
  name: 'dom',
  setup(builder) {
    if (checkout === root) return
    builder.onResolve({ filter: /\/packages\/dom\/(src|bench)\// }, (args) =>
      args.pluginData
        ? null
        : builder.resolve(
            path.resolve(args.resolveDir, args.path).replace(root, checkout),
            { resolveDir: checkout, kind: args.kind, pluginData: true },
          ),
    )
    builder.onResolve({ filter: /^@vue-godot\// }, (args) =>
      args.pluginData
        ? null
        : builder.resolve(args.path, {
            resolveDir: root,
            kind: args.kind,
            pluginData: true,
          }),
    )
  },
})

/** A Godot project with the same `page.js` and the same style sheet, compiled to a table as an app would do it. */
export async function buildGodotProject(
  css,
  { platform = 'macos', vapor = false } = {},
) {
  const id = vapor ? `${APP}.vapor` : APP
  const { GODOT_BIN: godot, GODOT_JS_RUNTIME: runtime } = process.env
  if (!godot || !runtime)
    throw new Error(
      'Set GODOT_BIN, and GODOT_JS_RUNTIME to the unpacked addons/godot_js_runtime of a release',
    )
  // The add-ons of an app for this platform that come from this checkout. On macOS the one for the desktop hands over
  // the keys at once; without it Godot takes them once in a frame.
  const own = {
    macos: {
      css: 'libvuegodot_css.macos.template_release.dylib',
      desktop: 'libvuegodot_desktop.macos.template_release.universal.framework',
    },
    android: { css: 'libvuegodot_css.android.template_release.arm64.so' },
  }[platform]
  const addons = [[runtime, 'godot_js_runtime']]
  for (const [name, library] of Object.entries(own)) {
    const folder = path.join(root, `packages/${name}/addon/vuegodot_${name}`)
    if (!fs.existsSync(path.join(folder, 'bin', library)))
      throw new Error(
        `Run \`npm run build:native --workspace=packages/${name}${platform === 'android' ? ' -- --platform android --arch arm64' : ''}\` first`,
      )
    addons.push([folder, `vuegodot_${name}`])
  }
  const project = path.join(
    artifacts,
    `godot-${platform}${vapor ? '-vapor' : ''}`,
  )
  fs.rmSync(project, { recursive: true, force: true })
  for (const folder of ['dist', 'race', '.godot'])
    fs.mkdirSync(path.join(project, folder), { recursive: true })
  await esbuild({
    entryPoints: [path.join(fixture, 'godot/main.ts')],
    outfile: path.join(project, 'dist/app.js'),
    bundle: true,
    minify: true,
    keepNames: true,
    format: 'cjs',
    target: 'es2022',
    external: ['godot', './page.js'],
    plugins: [domOf(vapor ? vaporCheckout() : root)],
    banner: { js: '/*! godot-js-runtime:format=commonjs */' },
    logLevel: 'warning',
  })
  fs.copyFileSync(
    path.join(site, vapor ? 'page-vapor.js' : 'page.js'),
    path.join(project, 'dist/page.js'),
  )

  // The editor of this computer loads the add-ons too, also for an Android export.
  const kept = new Set(['macos', platform])
  for (const [folder, name] of addons) {
    const addon = path.join(project, 'addons', name)
    fs.cpSync(folder, addon, {
      recursive: true,
      filter: (file) => {
        const [, target, kind] =
          /[/\\]bin[/\\]lib\w+\.(\w+)\.(template_\w+)/.exec(file) ?? []
        return !target || (kept.has(target) && kind === 'template_release')
      },
    })
    // The editor asks for the debug library. Only release libraries are measured.
    const descriptor = path.join(addon, `${name}.gdextension`)
    fs.writeFileSync(
      descriptor,
      fs
        .readFileSync(descriptor, 'utf8')
        .replaceAll('template_debug', 'template_release')
        .replace(/^(?!macos|android|\[|\w+ = |$).*$/gm, ''),
    )
  }
  fs.writeFileSync(
    path.join(project, '.godot/extension_list.cfg'),
    addons
      .map(([, name]) => `res://addons/${name}/${name}.gdextension\n`)
      .join(''),
  )

  const add = (name, data) =>
    fs.writeFileSync(path.join(project, 'race', name), data)
  add('app.vgcss', compileCss(css).table)
  add(
    'ua.vgcss',
    compileCss(
      fs.readFileSync(path.join(root, 'packages/css/src/ua.css'), 'utf8'),
    ).table,
  )
  // Godot would import a font file and leave the original out.
  add('inter.bin', fs.readFileSync(FONT.file))
  add(
    'job.json',
    JSON.stringify({
      viewport: VIEWPORT,
      font: { family: FONT.family, file: 'res://race/inter.bin' },
      ua: 'res://race/ua.vgcss',
      table: 'res://race/app.vgcss',
      fps: 0,
      lowProcessor: false,
      counts: false,
      ...(platform === 'android' && {
        file: `/sdcard/Android/data/${id}/files/job.json`,
      }),
    }),
  )
  fs.writeFileSync(
    path.join(project, 'project.godot'),
    `config_version=5
[application]
config/name="race"
run/main_scene="res://main.tscn"
boot_splash/show_image=false
[display]
window/size/viewport_width=${VIEWPORT[0]}
window/size/viewport_height=${VIEWPORT[1]}
window/size/borderless=true
window/size/no_focus=true
window/size/always_on_top=true
window/size/initial_position_type=0
window/handheld/orientation=1
window/dpi/allow_hidpi=true
[internationalization]
locale/include_text_server_data=true
[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
textures/vram_compression/import_etc2_astc=true
environment/defaults/default_clear_color=Color(1, 1, 1, 1)
[vue_godot_desktop]
macos/activation_policy="accessory"
`,
  )
  fs.writeFileSync(
    path.join(project, 'main.tscn'),
    '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://dist/app.js" id="1"]\n[node name="Main" type="Control"]\nscript = ExtResource("1")\n',
  )
  fs.writeFileSync(
    path.join(project, 'export_presets.cfg'),
    PRESETS[platform].replaceAll(`"${APP}"`, `"${id}"`),
  )
  compileBytecode(
    ['app', 'page'].map((name) => path.join(project, `dist/${name}.js`)),
    { godot, project },
  )
  return project
}

/** Exports with the release template of Godot. */
export function exportGodot(project, platform, target) {
  const godot = process.env.GODOT_BIN
  const options = { env: { ...process.env, ANDROID_ADB_SERVER_PORT: '5147' } }
  const common = ['--headless', '--audio-driver', 'Dummy', '--path', project]
  fs.rmSync(target, { recursive: true, force: true })
  run(godot, [...common, '--import'], options)
  const log = run(
    godot,
    [
      ...common,
      '--export-release',
      { macos: 'macOS', android: 'Android' }[platform],
      target,
    ],
    options,
  )
  if (!fs.existsSync(target))
    throw new Error(`Godot wrote no ${target}\n${log}`)
  return target
}

export const QUIET = ['godot/quiet.m', 'times.m']
/** A library for DYLD_INSERT_LIBRARIES: `quiet.m` keeps an app of Godot in the background, `times.m` takes times. */
export function buildLibrary(target, sources) {
  const frameworks = ['AppKit', 'Carbon', 'Metal'].flatMap((name) => [
    '-framework',
    name,
  ])
  execFileSync(
    'clang',
    [
      '-O2',
      '-dynamiclib',
      ...frameworks,
      '-o',
      target,
      ...sources.map((name) => path.join(fixture, name)),
    ],
    { stdio: 'inherit' },
  )
  return target
}

/** The host of WKWebView, the tool that reads processor time and memory, and the app of Godot without an icon in the Dock. */
export async function buildMacHosts(css, { vapor = false } = {}) {
  const host = path.join(artifacts, 'webview-host')
  for (const mode of vapor ? [false, true] : [false]) {
    const app = path.join(artifacts, mode ? 'race-vapor.app' : 'race.app')
    exportGodot(await buildGodotProject(css, { vapor: mode }), 'macos', app)
    // Without the hardened runtime, so that quiet.dylib can be loaded.
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], {
      stdio: 'ignore',
    })
  }
  const library = (name) => path.join(artifacts, `${name}.dylib`)
  buildLibrary(library('quiet'), QUIET)
  buildLibrary(library('times'), ['times.m'])
  execFileSync(
    'swiftc',
    ['-O', '-o', host, path.join(fixture, 'webkit/main.swift')],
    { stdio: 'inherit' },
  )
  for (const name of ['usage', 'steady'])
    execFileSync(
      'clang',
      [
        '-O2',
        '-o',
        path.join(artifacts, name),
        path.join(fixture, `${name}.c`),
      ],
      { stdio: 'inherit' },
    )
}

/** The app around the WebView of Android: a manifest, one class and the page. It needs no Gradle. */
export function buildWebViewApk() {
  const sdk =
    process.env.ANDROID_HOME ?? path.join(os.homedir(), 'Library/Android/sdk')
  const newest = (folder) =>
    path.join(
      sdk,
      folder,
      fs
        .readdirSync(path.join(sdk, folder))
        .filter((name) => /\d/.test(name))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0],
    )
  const tool = (name) => path.join(newest('build-tools'), name)
  const platform = path.join(newest('platforms'), 'android.jar')
  const work = path.join(artifacts, 'webview-android')
  const apk = path.join(artifacts, 'race-webview.apk')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(path.join(work, 'classes'), { recursive: true })
  const plain = path.join(work, 'plain.apk')
  const source = path.join(fixture, 'android')
  run('javac', [
    '-nowarn',
    '--release',
    '17',
    '-classpath',
    platform,
    '-d',
    path.join(work, 'classes'),
    path.join(source, 'MainActivity.java'),
  ])
  const classes = fs
    .readdirSync(path.join(work, 'classes'), { recursive: true })
    .filter((name) => name.endsWith('.class'))
    .map((name) => path.join(work, 'classes', name))
  run(tool('d8'), [
    '--release',
    '--min-api',
    '24',
    '--lib',
    platform,
    '--output',
    work,
    ...classes,
  ])
  run(tool('aapt2'), [
    'link',
    '-o',
    plain,
    '-I',
    platform,
    '--manifest',
    path.join(source, 'AndroidManifest.xml'),
    '-A',
    site,
  ])
  run('zip', ['-q', '-j', plain, path.join(work, 'classes.dex')])
  fs.rmSync(apk, { force: true })
  run(tool('zipalign'), ['4', plain, apk])
  const { path: keystore, user, password } = releaseKey()
  run(tool('apksigner'), [
    'sign',
    '--ks',
    keystore,
    '--ks-key-alias',
    user,
    '--ks-pass',
    `pass:${password}`,
    '--key-pass',
    `pass:${password}`,
    apk,
  ])
  return apk
}

/** The key of Android for debug builds, unless the variables of Godot name another one. */
export function releaseKey() {
  const {
    GODOT_ANDROID_KEYSTORE_RELEASE_PATH: file,
    GODOT_ANDROID_KEYSTORE_RELEASE_USER: user,
    GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: password,
  } = process.env
  return file
    ? { path: file, user, password }
    : {
        path: path.join(os.homedir(), '.android/debug.keystore'),
        user: 'androiddebugkey',
        password: 'android',
      }
}

/** The release APK of vue-godot. */
export async function buildGodotApk(css, { vapor = false } = {}) {
  const { path: file, user, password } = releaseKey()
  Object.assign(process.env, {
    GODOT_ANDROID_KEYSTORE_RELEASE_PATH: file,
    GODOT_ANDROID_KEYSTORE_RELEASE_USER: user,
    GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: password,
  })
  return exportGodot(
    await buildGodotProject(css, { platform: 'android', vapor }),
    'android',
    path.join(artifacts, `race-godot${vapor ? '-vapor' : ''}.apk`),
  )
}
