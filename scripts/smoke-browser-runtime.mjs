// Runs the runtime suites of the packages, such as @vue-godot/browser, in a headless
// stock Godot with the real JavaScript runtime, against local test servers.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] \
//     node scripts/smoke-browser-runtime.mjs [suite.ts ...]
//
// Without a suite argument, every packages/*/test/runtime/*.suite.ts runs. EXPORTED=1
// exports each as a release app of this Mac, and with ANDROID_SERIAL, the serial number
// of a device or an emulator, as one for Android.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { startBrowserTestServers } from './utils/browser-test-servers.mjs'
import { runSuite } from './utils/runtime-suite.mjs'
import { repoRoot, resolveGodotCommand } from './smoke-utils.mjs'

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
      const passed = await runSuite(godot, suite, {
        ...servers,
        preconnect: [servers.env.VG_TEST_HTTPS],
        isExported: process.env.EXPORTED === '1',
        ...(process.env.ANDROID_SERIAL && {
          android: { ports: Object.values(servers.env).map((url) => new URL(url).port) },
          timeout: 300_000,
        }),
      })
      ok = passed && ok
    }
    if (!ok) process.exitCode = 1
  } finally {
    await servers.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
