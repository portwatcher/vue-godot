// Builds one suite of test/runtime/suite-runner.ts and runs it in a headless Godot with the real JavaScript runtime.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'vite'
import { windowless } from '../../packages/css/scripts/windowless.mjs'
import { commonJsBundleFormat } from '../../packages/runtime-tscn/dist/bundle-format.js'
import {
  godotCommandArguments,
  installBuiltRuntime,
  repoRoot,
  runAsync,
} from '../smoke-utils.mjs'
import { runOnAndroid } from './android-suite.mjs'
import { runAsMacApp } from './export-suite.mjs'
import { runOnWeb } from './web-suite.mjs'

const RUN_TIMEOUT_MS = 90_000

/** What `rendering_method` of Godot can be. */
export const RENDERERS = ['forward_plus', 'mobile', 'gl_compatibility']

function writeProject(projectDir, trustedCertificate, renderer, preconnect) {
  if (trustedCertificate) {
    fs.writeFileSync(path.join(projectDir, 'trusted.crt'), trustedCertificate)
  }
  fs.writeFileSync(
    path.join(projectDir, 'project.godot'),
    [
      'config_version=5',
      '[application]',
      'config/name="vue-godot browser runtime suite"',
      'run/main_scene="res://app.tscn"',
      '[rendering]',
      `renderer/rendering_method="${renderer}"`,
      ...(trustedCertificate
        ? [
            '[network]',
            'tls/certificate_bundle_override="res://trusted.crt"',
          ]
        : []),
      '[godot_js_runtime]',
      `network/preconnect=PackedStringArray(${preconnect.map((origin) => JSON.stringify(origin)).join()})`,
      '',
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(projectDir, 'app.tscn'),
    [
      '[gd_scene load_steps=2 format=3]',
      '[ext_resource type="Script" path="res://dist/app.js" id="1"]',
      '[node name="Suite" type="Node"]',
      'script = ExtResource("1")',
      '',
    ].join('\n'),
  )
}

/** Puts the add-on of a package into the project, next to the runtime. */
export function installAddon(projectDir, source) {
  const name = path.basename(source)
  fs.cpSync(source, path.join(projectDir, 'addons', name), { recursive: true })
  // The one of `@vue-godot/android` is a plugin for the export.
  if (!fs.existsSync(path.join(source, `${name}.gdextension`))) return
  fs.appendFileSync(
    path.join(projectDir, '.godot/extension_list.cfg'),
    `res://addons/${name}/${name}.gdextension\n`,
  )
}

async function runHere(
  godot,
  projectDir,
  { env, godotArguments, renderer, timeout },
) {
  const command = [
    godot,
    godotCommandArguments([
      ...(renderer ? [] : ['--headless']),
      '--audio-driver',
      'Dummy',
      ...godotArguments,
      '--path',
      projectDir,
    ]),
  ]
  const result = await runAsync(
    ...(renderer ? windowless(...command, [640, 360]) : command),
    {
      allowFailure: true,
      timeout,
      env: { ...process.env, ...env },
    },
  )
  return `${result.stdout}\n${result.stderr}`
}

/** Puts the suite into an empty folder as a project of Godot. The options are the ones of runSuite(). */
export async function writeSuite(
  projectDir,
  suite,
  {
    trustedCertificate,
    addons = [],
    files = {},
    renderer = 'gl_compatibility',
    preconnect = [],
  },
) {
  writeProject(projectDir, trustedCertificate, renderer, preconnect)
  await build({
    root: path.dirname(suite),
    configFile: false,
    logLevel: 'warn',
    plugins: [commonJsBundleFormat()],
    // Vue asks for it.
    define: {
      'process.env.NODE_ENV': '"development"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    build: {
      lib: { entry: suite, formats: ['cjs'], fileName: () => 'app.js' },
      outDir: path.join(projectDir, 'dist'),
      emptyOutDir: true,
      minify: process.env.MINIFY === '1',
      target: 'es2020',
      rollupOptions: { external: ['godot'], output: { exports: 'named' } },
    },
  })
  installBuiltRuntime(projectDir)
  for (const addon of addons) installAddon(projectDir, addon)
  for (const [name, source] of Object.entries(files)) {
    fs.copyFileSync(source, path.join(projectDir, name))
  }
}

/** Whether every case passed, without an error in a script of Godot. */
export function hasPassed(output) {
  const summary = /\[runtime-suite\] DONE passed=(\d+) failed=(\d+)/.exec(output)
  // Godot goes on after an error in GDScript, and the function returns the zero of its type.
  return summary !== null && summary[2] === '0' && summary[1] !== '0' && !output.includes('SCRIPT ERROR')
}

/**
 * Resolves to whether every case passed, without an error in a script of Godot.
 *
 * `trustedCertificate` is the PEM text of one that Godot trusts, `env` what the suite
 * reads, `addons` the directories of more add-ons, and `files` has more files of the
 * project, by their name in it. `preconnect` is the project setting of the runtime. Godot draws only with a
 * `renderer`, such as `mobile`, and shows no window then on a Mac.
 *
 * With `isExported` the suite is a release app of this Mac, without a renderer.
 * With `android` it is an app on the device of `ANDROID_SERIAL`, and
 * `android.ports` of this computer are there at 127.0.0.1 for TCP.
 * With `web` it is a page in Chrome, with the options of `runOnWeb()`.
 */
export async function runSuite(
  godot,
  suite,
  {
    trustedCertificate,
    env = {},
    addons = [],
    files = {},
    preconnect,
    godotArguments = [],
    renderer,
    timeout = RUN_TIMEOUT_MS,
    android,
    web,
    isExported = false,
  },
) {
  const name = path.relative(repoRoot, suite)
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-browser-'))
  try {
    await writeSuite(projectDir, suite, {
      trustedCertificate,
      addons,
      files,
      renderer,
      preconnect,
    })

    const output = android
      ? await runOnAndroid(godot, projectDir, { env, renderer, timeout, ...android })
      : web
        ? await runOnWeb(godot, projectDir, { env, timeout, ...web })
        : isExported
          ? await runAsMacApp(godot, projectDir, { env, timeout })
          : await runHere(godot, projectDir, {
              env,
              godotArguments,
              renderer,
              timeout,
            })
    const failed = !hasPassed(output)
    console.log(
      failed || process.env.VERBOSE
        ? output
        : output
            .split('\n')
            .filter((line) => line.includes('[runtime-suite]'))
            .join('\n'),
    )
    console.log(`${failed ? 'FAIL' : 'PASS'} ${name}`)
    return !failed
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true })
  }
}
