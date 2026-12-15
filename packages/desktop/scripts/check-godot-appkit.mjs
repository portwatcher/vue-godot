// Compiles native/src/macos/godot_appkit.mm with a small AppKit program and
// runs it: non-activating windows keep the style mask Godot reads, and the
// guard skips Godot's unbundled-start activation only during the launch.
// Windows are never ordered in (nothing appears on screen). macOS only;
// smoke:native runs it.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const nativeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../native')

export function runGodotAppKitCheck() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-godot-appkit-'))
  try {
    const binary = path.join(dir, 'godot-appkit-check')
    const compile = spawnSync(
      'clang++',
      [
        '-std=c++17',
        '-fobjc-arc',
        '-framework',
        'AppKit',
        path.join(nativeRoot, 'tests/godot_appkit_check.mm'),
        path.join(nativeRoot, 'src/macos/godot_appkit.mm'),
        '-o',
        binary,
      ],
      { encoding: 'utf-8' },
    )
    if (compile.status !== 0) return { ok: false, failures: [`compile: ${compile.stderr}`] }
    const run = spawnSync(binary, [], { encoding: 'utf-8', timeout: 60_000 })
    const line = (run.stdout ?? '').split('\n').find((entry) => entry.startsWith('GODOT_APPKIT '))
    if (!line) return { ok: false, failures: [`no report: ${run.stdout}${run.stderr}`] }
    const report = JSON.parse(line.slice('GODOT_APPKIT '.length))
    return { ok: run.status === 0 && report.failures.length === 0, ...report }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runGodotAppKitCheck()
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.ok ? 0 : 1)
}
