// Runs the @vue-godot/browser and @vue-godot/intl runtime suites in a headless
// stock Godot with the real JavaScript runtime, against local test servers.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] \
//     node scripts/smoke-browser-runtime.mjs [suite.ts ...]
//
// Without a suite argument, every packages/*/test/runtime/*.suite.ts runs.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import { commonJsBundleFormat } from '../packages/runtime-tscn/dist/bundle-format.js'
import { startBrowserTestServers } from './utils/browser-test-servers.mjs'
import {
  godotCommandArguments,
  installBuiltRuntime,
  repoRoot,
  resolveGodotCommand,
  runAsync,
} from './smoke-utils.mjs'

const RUN_TIMEOUT_MS = 90_000

function findSuites() {
  const packagesDir = path.join(repoRoot, 'packages')
  return fs.readdirSync(packagesDir).flatMap((name) => {
    const directory = path.join(packagesDir, name, 'test/runtime')
    if (!fs.existsSync(directory)) return []
    return fs
      .readdirSync(directory)
      .filter((file) => file.endsWith('.suite.ts'))
      .map((file) => path.join(directory, file))
  })
}

function writeProject(projectDir, trustedCertificate) {
  fs.writeFileSync(path.join(projectDir, 'trusted.crt'), trustedCertificate)
  fs.writeFileSync(
    path.join(projectDir, 'project.godot'),
    [
      'config_version=5',
      '[application]',
      'config/name="vue-godot browser runtime suite"',
      'run/main_scene="res://app.tscn"',
      '[rendering]',
      'renderer/rendering_method="gl_compatibility"',
      '[network]',
      'tls/certificate_bundle_override="res://trusted.crt"',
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

async function runSuite(godot, suite, servers) {
  const name = path.relative(repoRoot, suite)
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-browser-'))
  try {
    writeProject(projectDir, servers.trustedCertificate)
    await build({
      root: path.dirname(suite),
      configFile: false,
      logLevel: 'warn',
      plugins: [commonJsBundleFormat()],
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

    const result = await runAsync(
      godot,
      godotCommandArguments([
        '--headless',
        '--audio-driver',
        'Dummy',
        '--path',
        projectDir,
      ]),
      {
        allowFailure: true,
        timeout: RUN_TIMEOUT_MS,
        env: { ...process.env, ...servers.env },
      },
    )
    const output = `${result.stdout}\n${result.stderr}`
    const summary = /\[runtime-suite\] DONE passed=(\d+) failed=(\d+)/.exec(
      output,
    )
    const failed = !summary || summary[2] !== '0' || summary[1] === '0'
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

async function main() {
  const godot = resolveGodotCommand()
  if (!godot) {
    console.log(
      '[browser-runtime] skipped: set GODOT_BIN to a Godot executable',
    )
    return
  }
  const requested = process.argv.slice(2).map((file) => path.resolve(file))
  const suites = requested.length > 0 ? requested : findSuites()
  const servers = await startBrowserTestServers()
  try {
    // One at a time: the suites measure time and share the test servers.
    let ok = true
    for (const suite of suites) {
      ok = (await runSuite(godot, suite, servers)) && ok
    }
    if (!ok) process.exitCode = 1
  } finally {
    await servers.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
