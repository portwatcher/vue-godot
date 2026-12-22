// Records the output of every Intl case in Chrome as the test reference.
//   CHROME_BIN=<chrome> node scripts/chrome-reference.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const chrome =
  process.env.CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const cases = fs
  .readFileSync(path.join(packageDir, 'test/intl-cases.mjs'), 'utf-8')
  .replace(/^export /gm, '')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-intl-'))
try {
  const page = path.join(work, 'page.html')
  // Base64 keeps the DOM dump free of HTML escapes.
  fs.writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><pre id="o"></pre><script>${cases}
const bytes = new TextEncoder().encode(JSON.stringify(runIntlCases(Intl)))
let binary = ''
for (const byte of bytes) binary += String.fromCharCode(byte)
document.getElementById('o').textContent = btoa(binary)
</script>`,
  )
  const result = spawnSync(
    chrome,
    [
      '--headless',
      '--disable-gpu',
      '--no-first-run',
      `--user-data-dir=${path.join(work, 'profile')}`,
      '--dump-dom',
      `file://${page}`,
    ],
    { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
  )
  const match = /<pre id="o">([^<]+)<\/pre>/.exec(result.stdout ?? '')
  if (!match) throw new Error(`Chrome gave no result: ${result.stderr}`)
  const version = spawnSync(chrome, ['--version'], { encoding: 'utf-8' })
  const reference = {
    source: version.stdout.trim(),
    results: JSON.parse(Buffer.from(match[1], 'base64').toString('utf-8')),
  }
  const output = path.join(packageDir, 'test/fixtures/chrome-reference.json')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, `${JSON.stringify(reference, null, 1)}\n`)
  console.log(
    `${reference.source}: ${Object.keys(reference.results).length} cases`,
  )
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
