// Compiles a small Objective-C++ check program with add-on sources and runs
// it. The program prints `<MARKER> {json}` with a `failures` array. macOS only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const nativeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native')

/**
 * @param {{ name: string, marker: string, sources: string[], frameworks: string[] }} check
 *   sources are relative to native/.
 */
// `flags`: extra compiler flags (for example ['-fsanitize=thread']).
export function runNativeCheck({ name, marker, sources, frameworks, flags = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vgd-${name}-`))
  try {
    const binary = path.join(dir, name)
    const compile = spawnSync(
      'clang++',
      [
        '-std=c++17',
        '-fobjc-arc',
        ...flags,
        ...frameworks.flatMap((framework) => ['-framework', framework]),
        ...sources.map((source) => path.join(nativeRoot, source)),
        '-o',
        binary,
      ],
      { encoding: 'utf-8' },
    )
    if (compile.status !== 0) return { ok: false, failures: [`compile: ${compile.stderr}`] }
    const run = spawnSync(binary, [], { encoding: 'utf-8', timeout: 180_000 })
    const line = (run.stdout ?? '').split('\n').find((entry) => entry.startsWith(`${marker} `))
    if (!line) return { ok: false, failures: [`no report: ${run.stdout}${run.stderr}`] }
    const report = JSON.parse(line.slice(marker.length + 1))
    // A sanitizer reports on stderr and may still exit 0.
    const sanitizer = (run.stderr ?? '').includes('WARNING: ThreadSanitizer') || (run.stderr ?? '').includes('ERROR: AddressSanitizer')
    if (sanitizer) report.failures.push(`sanitizer: ${run.stderr.slice(0, 4000)}`)
    return { ok: run.status === 0 && report.failures.length === 0, ...report }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Run a check from the command line: print the report, exit 1 on failure. */
export function runNativeCheckCli(check) {
  const result = check()
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.ok ? 0 : 1)
}
