import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const script = process.env.PATCHED_CRATES_SCRIPT ?? new URL('../scripts/patched-crates.mjs', import.meta.url).href
const { applyPatch, preparePatchedCrate } = await import(script)

const LIBRARY = 'fn one() {}\n\nfn two() -> u8 {\n    1\n}\n\nfn three() {}\n'
const PATCHED = LIBRARY.replace('    1\n', '    // Changed.\n    2\n')
const HUNK = `@@ -1,7 +1,8 @@
 fn one() {}
${' '}
 fn two() -> u8 {
-    1
+    // Changed.
+    2
 }
${' '}
 fn three() {}
`
const PATCH = `--- a/src/lib.rs\n+++ b/src/lib.rs\n${HUNK}`

function temporary(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-crates-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  return folder
}

function write(root, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
}

test('a patch changes a file, or it is an error', (t) => {
  const root = temporary(t)
  const file = path.join(root, 'src/lib.rs')
  const apply = (patch, library = LIBRARY) => {
    write(root, { 'src/lib.rs': library })
    applyPatch(root, patch)
    return fs.readFileSync(file, 'utf8')
  }
  assert.equal(apply(PATCH), PATCHED)
  assert.equal(apply(`diff --git a/src/lib.rs b/src/lib.rs\nindex 1..2 100644\n${PATCH}`), PATCHED)
  for (const [patch, library, message] of [
    [PATCH, PATCHED, /fits 0 times in src\/lib\.rs/],
    [PATCH, LIBRARY + LIBRARY, /fits 2 times/],
    [PATCH, LIBRARY.replaceAll('\n', '\r\n'), /fits 0 times/],
    [PATCH.replaceAll('src/lib.rs', 'src/other.rs'), LIBRARY, /ENOENT/],
    [PATCH.replace('+    2\n', ''), LIBRARY, /damaged/],
    [PATCH.replace(HUNK, ''), LIBRARY, /damaged/],
    [PATCH.replace('+++ b/src/lib.rs', '+++ /dev/null'), LIBRARY, /can only change files/],
    ['', LIBRARY, /no files/],
  ]) {
    assert.throws(() => apply(patch, library), message)
    assert.equal(fs.readFileSync(file, 'utf8'), library)
  }
})

/** A package in a repository that ignores native/third_party, and a server with the archive of its crate. */
async function project(t, waitFor) {
  const root = temporary(t)
  const crate = { name: 'sample', version: '1.0.0', patch: 'sample.patch' }
  write(root, {
    '.gitignore': 'native/third_party/\n',
    'native/patches/sample.patch': `diff --git a/src/lib.rs b/src/lib.rs\n${PATCH}`,
    'pack/sample-1.0.0/src/lib.rs': LIBRARY,
  })
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('tar', ['-czf', '../sample.crate', 'sample-1.0.0'], { cwd: path.join(root, 'pack') })
  const archive = fs.readFileSync(path.join(root, 'sample.crate'))
  crate.sha256 = createHash('sha256').update(archive).digest('hex')
  // Nobody gets the archive before all have asked. Then one after the other gets it.
  const waiting = []
  const server = http.createServer((request, response) => {
    waiting.push(response)
    if (waiting.length === waitFor) waiting.forEach((one, at) => setTimeout(() => one.end(archive), 100 * at))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const toml = path.join(root, 'native/core/Cargo.toml')
  write(root, { 'native/core/Cargo.toml': '[patch.crates-io]\n' })
  return { root, crate, toml, registry: `http://127.0.0.1:${server.address().port}` }
}

/** The message of the error has the line for Cargo.toml. */
async function addLine({ root, crate, toml, registry }) {
  const error = await preparePatchedCrate(crate, root, registry).then(() => null, (reason) => reason)
  const line = /^sample = \{ path = "..\/third_party\/sample-[\da-f]{12}" \}$/m.exec(error?.message)?.[0]
  assert.ok(line, String(error))
  fs.appendFileSync(toml, `${line}\n`)
}

test('a changed patch needs another folder in Cargo.toml', async (t) => {
  const one = await project(t, 1)
  await addLine(one)
  const folder = await preparePatchedCrate(one.crate, one.root, one.registry)
  assert.equal(fs.readFileSync(path.join(folder, 'src/lib.rs'), 'utf8'), PATCHED)
  fs.appendFileSync(path.join(one.root, 'native/patches/sample.patch'), '\n')
  await assert.rejects(preparePatchedCrate(one.crate, one.root, one.registry), /Cargo\.toml needs this line/)
})

test('a patch that does not fit leaves nothing', async (t) => {
  const one = await project(t, 1)
  const patch = path.join(one.root, 'native/patches/sample.patch')
  fs.writeFileSync(patch, fs.readFileSync(patch, 'utf8').replace('-    1', '-    3'))
  await addLine(one)
  await assert.rejects(preparePatchedCrate(one.crate, one.root, one.registry), /fits 0 times/)
  assert.deepEqual(fs.readdirSync(path.join(one.root, 'native/third_party')), [])
})

test('builds at the same time', async (t) => {
  const BUILDS = 6
  const one = await project(t, BUILDS)
  await addLine(one)
  // As cargo does, each reads the crate from the moment that it is there.
  const build = `
    import fs from 'node:fs'
    import { preparePatchedCrate } from ${JSON.stringify(script)}
    const [crate, root, registry] = JSON.parse(process.argv[1])
    const file = await preparePatchedCrate(crate, root, registry) + '/src/lib.rs'
    const { ino } = fs.statSync(file)
    for (const end = Date.now() + 800; Date.now() < end; ) {
      if (fs.readFileSync(file, 'utf8') !== ${JSON.stringify(PATCHED)}) throw new Error('not patched')
      if (fs.statSync(file).ino !== ino) throw new Error('another file')
    }`
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', build, JSON.stringify([one.crate, one.root, one.registry])])
  const results = await Promise.allSettled(Array.from({ length: BUILDS }, run))
  const errors = results.flatMap(({ reason }) => (reason ? [/^\w*Error.*/m.exec(reason.stderr)?.[0]] : []))
  assert.deepEqual(errors, [])
  assert.equal(fs.readdirSync(path.join(one.root, 'native/third_party')).length, 1)
})
