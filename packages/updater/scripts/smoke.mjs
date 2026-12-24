// Runs the add-on in Godot: every start, download and way back that the README promises.
//   GODOT_BIN=<Godot> node scripts/smoke.mjs [part of a case name]
// The project is temporary. Its app is GDScript, so no JavaScript runtime is necessary.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireGodotExecutable } from '../../desktop/scripts/lib/godot.mjs'
import { makePack, signedBytes } from '../bin/vue-godot-update.mjs'
import { writeZip } from '../bin/zip.mjs'

const { executable } = requireGodotExecutable()
const here = path.dirname(fileURLToPath(import.meta.url))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-updater-'))
const project = path.join(work, 'project')
const NAME = 'vue-godot-updater-smoke'
const FILLER = Buffer.alloc(3_000_000, 'not much to compress 0123456789 ')
for (let i = 0; i < FILLER.length; i++) FILLER[i] ^= (i * 2654435761) >>> 24

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const oldKey = keyPair()
const newKey = generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const strangeKey = keyPair()

const config = (version, more = {}) => ({
  app: 'org.example.app', version, name: `v${version}`, nativeId: 'aa11', publicKeys: [oldKey.publicKey, newKey.publicKey], ...more,
})
const appFiles = (settings) => [
  ['vue_godot_update.json', JSON.stringify(settings)],
  ['dist/version.txt', `text ${settings.version}`],
  ['dist/code.gd', `const VERSION := ${settings.version}\n`],
]

function install(settings) {
  for (const [name, text] of appFiles(settings)) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true })
    fs.writeFileSync(path.join(project, name), text)
  }
}

/** A release: the pack that the tool makes from an APK, and its signature. */
function release(version, { key = oldKey, edit = (manifest) => manifest, files: extra = [], ...more } = {}) {
  // A later file replaces an earlier one with the same name.
  const files = [...new Map([...appFiles(config(version, more)), ['dist/filler.bin', FILLER], ...extra])]
  const apk = writeZip(files.map(([name, data]) => [`assets/${name}`, Buffer.from(data)]))
  const made = makePack(apk)
  const manifest = JSON.stringify(edit(JSON.parse(made.manifest)))
  const signature = sign('sha256', signedBytes(manifest), key.privateKey).toString('base64')
  return { pack: made.pack, manifest, signature }
}

/* ------------------------------------------------------------------ server */

let answer = (_request, response) => response.end()
const server = http.createServer((request, response) => answer(request, response))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/pack.zip`
const serve = (body, { cutAt, status = 200, slow = false, once = false } = {}) => {
  answer = (_request, response) => {
    response.writeHead(status, { 'content-length': body.length })
    if (cutAt !== undefined) response.write(body.subarray(0, cutAt), () => setTimeout(() => response.destroy(), 200))
    else if (slow) {
      response.write(body.subarray(0, body.length / 2))
      if (once) slow = false
    }
    else response.end(body)
  }
}

/* --------------------------------------------------------------------- app */

let userFolder
/** Starts the app; the result has the value of each report. */
function run(commands = [], { killOn, check = true, needsStart = true, lock = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '--headless', '--audio-driver', 'Dummy', '--path', project, '--', ...commands.map((command) => JSON.stringify(command)),
    ], { env: { ...process.env, ...(lock && { SMOKE_LOCK: '1' }) } })
    let output = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    const read = (chunk) => {
      output += chunk
      if (killOn && output.includes(killOn)) child.kill('SIGKILL')
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('error', reject)
    child.on('close', () => {
      clearTimeout(timer)
      const reports = [...output.matchAll(/^SMOKE (.*)$/gm)].map((match) => JSON.parse(match[1]))
      const start = reports.find(([name]) => name === 'start')?.[1]
      // A release build crashes where the editor only prints this.
      if (check && output.includes('SCRIPT ERROR')) return reject(new Error(output))
      const seen = {
        loads: output.match(/^LOAD$/gm)?.length ?? 0, early: /^EARLY$/m.test(output), restarts: /^RESTART$/m.test(output),
      }
      if (!start && !needsStart) return resolve({ output, ...seen })
      if (!start) return reject(new Error(`The app did not start:\n${output}`))
      userFolder ??= start.user
      if (!killOn && reports.length !== commands.length + 1) {
        return reject(new Error(`A command has no report:\n${output}`))
      }
      resolve({ start, ...seen, results: reports.slice(1).map(([, value]) => value), output, running: check ? runningVersion(start) : undefined })
    })
  })
}

/** The version, after a check that the state, a text file and a script agree. */
function runningVersion({ state, text, code }) {
  // Updates are off.
  if (state.running.version === 0) return 0
  assert.equal(text, `text ${state.running.version}`)
  assert.equal(code, state.running.version)
  assert.equal(state.running.name, `v${state.running.version}`)
  return state.running.version
}

/** Starts the app, and again as often as it asks for that. */
async function runAll() {
  const starts = []
  do {
    assert.ok(starts.length < 5, 'The app restarts without an end')
    starts.push(await run([], { needsStart: false }))
  } while (starts.at(-1).restarts)
  return starts
}

const signed = ({ manifest, signature }) => ({ manifest, signature })
const accepts = (update) => ({ run: 'accepts', ...signed(update) })
const download = (update, more = {}) => ({ run: 'download', url, ...signed(update), ...more })
const confirm = { run: 'confirm' }
const updaterFolder = () => path.join(userFolder, 'vue_godot_updater')
const files = () => (fs.existsSync(updaterFolder()) ? fs.readdirSync(updaterFolder()).sort() : [])
const packFile = (update) => path.join(updaterFolder(), `${JSON.parse(update.manifest).sha256}.zip`)

async function get(update, more = []) {
  serve(update.pack)
  const { results } = await run([download(update), ...more])
  assert.deepEqual(results[0].result, [''])
}
async function update(version) {
  const made = release(version)
  await get(made)
  assert.equal((await run([confirm])).running, version)
  return made
}

/* ------------------------------------------------------------------- cases */

const cases = {
  async 'accepts only a signed, newer pack of this app and native part'() {
    const ok = release(2)
    const checks = [
      ['ok', ok],
      ['ok', release(2, { key: newKey })],
      ['bad-signature', release(2, { key: strangeKey })],
      ['bad-signature', { ...ok, manifest: ok.manifest.replace('"version":2', '"version":3') }],
      ['bad-signature', { ...ok, manifest: `${ok.manifest} ` }],
      ['bad-signature', { ...ok, signature: '' }],
      ['bad-signature', { ...ok, signature: 'AAAA' }],
      ['bad-signature', { ...ok, signature: '%%%' }],
      ['bad-manifest', release(2, { app: 'org.example.other' })],
      ['bad-manifest', release(2, { edit: (manifest) => ({ ...manifest, format: 2 }) })],
      ['bad-manifest', release(2, { edit: ({ sha256: _, ...manifest }) => manifest })],
      ['bad-manifest', release(2, { edit: (manifest) => ({ ...manifest, sha256: `../${manifest.sha256.slice(3)}` }) })],
      ['bad-manifest', release(2, { edit: (manifest) => ({ ...manifest, version: '2' }) })],
      ['bad-manifest', release(2, { edit: () => [] })],
      ['other-native', release(2, { nativeId: 'bb22' })],
      ['not-newer', release(1)],
    ]
    const { results, running } = await run(checks.map(([, made]) => accepts(made)))
    assert.deepEqual(results, checks.map(([verdict]) => verdict))
    assert.equal(running, 1)
  },
  async 'refuses a download that accepts() refuses'() {
    serve(Buffer.alloc(10))
    const { results } = await run([download(release(2, { key: strangeKey }))])
    assert.deepEqual(results[0].result, ['bad-signature'])
    assert.deepEqual(files(), [])
  },
  async 'downloads, starts the new version and keeps it after confirm'() {
    const made = release(2)
    serve(made.pack)
    const { results, running } = await run([download(made), download(made)])
    assert.equal(running, 1)
    const { progress, result, state } = results[0]
    assert.deepEqual(result, [''])
    assert.deepEqual(progress.at(-1), [made.pack.length, made.pack.length])
    assert.ok(progress.every(([received], i) => i === 0 || received >= progress[i - 1][0]))
    assert.equal(state.running.version, 1)
    // The second time the file is there already.
    assert.deepEqual(results[1].progress, [[made.pack.length, made.pack.length]])
    const first = await run([confirm])
    assert.equal(first.running, 2)
    assert.equal(first.start.beforeMain, true)
    for (let i = 0; i < 2; i++) assert.equal((await run()).running, 2)
    assert.equal(files().length, 2)
    const third = await update(3)
    assert.equal((await run()).running, 3)
    assert.deepEqual(files(), [path.basename(packFile(third)), 'state.json'].sort())
  },
  async 'a version that does not confirm: back at once, and refused after two times'() {
    await update(2)
    const broken = release(3)
    await get(broken)
    assert.equal((await run()).running, 3)
    const back = await run([accepts(broken)])
    assert.equal(back.running, 2)
    assert.deepEqual(back.start.state.failed, [])
    assert.deepEqual(back.results, ['ok'])
    // The file is still there: no server is necessary.
    serve(Buffer.alloc(0), { status: 500 })
    assert.equal(files().length, 3)
    const again = await run([download(broken)])
    assert.deepEqual(again.results[0].result, [''])
    assert.equal((await run()).running, 3)
    const { results, running, start } = await run([accepts(broken), download(broken), accepts(release(4))])
    assert.equal(running, 2)
    assert.deepEqual(start.state.failed, [3])
    assert.equal(files().length, 2)
    assert.equal(results[0], 'failed-before')
    assert.deepEqual(results[1].result, ['failed-before'])
    assert.equal(results[2], 'ok')
    await update(4)
    assert.equal((await run()).running, 4)
  },
  async 'a main scene that does not load: one restart, and the good version runs'() {
    await update(2)
    const broken = release(3, { files: [['main.tscn', 'not a scene']] })
    await get(broken)
    for (const [verdict, failed] of [['ok', []], ['failed-before', [3]]]) {
      const starts = await runAll()
      assert.deepEqual(starts.map(({ restarts }) => restarts), [true, false])
      assert.equal(starts[1].running, 2)
      assert.deepEqual(starts[1].start.state.failed, failed)
      // The first time this uses the file that is there.
      assert.deepEqual((await run([accepts(broken), download(broken)])).results.map((value) => value.result ?? value), [verdict, [failed.length ? verdict : '']])
    }
    assert.equal(files().length, 2)
  },
  async 'no restart when the failed start cannot be written down'() {
    await update(2)
    await get(release(3, { files: [['main.tscn', 'not a scene']] }))
    // The disk is full after the note of the trial, and stays full.
    const locked = await run([], { needsStart: false, lock: true })
    try {
      assert.equal(locked.start, undefined)
      assert.equal(locked.restarts, false)
      for (let i = 0; i < 2; i++) assert.equal((await run()).running, 2)
    } finally {
      fs.chmodSync(updaterFolder(), 0o700)
    }
    assert.deepEqual((await run()).start.state.failed, [])
    // One failure is counted, not one for each start.
    assert.equal(JSON.parse(fs.readFileSync(path.join(updaterFolder(), 'state.json'), 'utf-8')).failures['3'], 1)
  },
  async 'only a trial loads the main scene first, and Godot does not load it again'() {
    const builtIn = await run()
    assert.deepEqual([builtIn.loads, builtIn.early], [1, false])
    await get(release(2))
    const trial = await run([confirm])
    assert.deepEqual([trial.running, trial.loads, trial.early], [2, 1, true])
    const normal = await run()
    assert.deepEqual([normal.running, normal.loads, normal.early], [2, 1, false])
  },
  async 'no other download while a version is on trial'() {
    await get(release(2))
    serve(release(3).pack)
    const { results } = await run([download(release(3)), confirm, download(release(3))])
    assert.deepEqual(results[0].result, ['busy'])
    assert.deepEqual(results[2].result, [''])
    assert.equal((await run([confirm])).running, 3)
  },
  async 'a broken connection, a wrong answer or a wrong file changes nothing'() {
    await update(2)
    const made = release(3)
    const wrong = Buffer.from(made.pack)
    wrong[wrong.length >> 1] ^= 1
    for (const [reason, body, options] of [
      ['network', made.pack, { cutAt: made.pack.length >> 1 }],
      ['network', made.pack, { status: 404 }],
      ['network', made.pack.subarray(0, 1000), {}],
      ['bad-file', wrong, {}],
      ['bad-file', Buffer.concat([made.pack, Buffer.from('more')]), {}],
    ]) {
      serve(body, options)
      const { results, running } = await run([download(made)])
      assert.deepEqual(results[0].result, [reason])
      assert.equal(running, 2)
      assert.equal(files().length, 2)
    }
    server.closeAllConnections()
    await get(made)
    assert.equal((await run([confirm])).running, 3)
  },
  async 'follows a redirect to another host'() {
    const made = release(2)
    const target = `http://localhost:${server.address().port}/signed?a=1&b=%2F`
    answer = (request, response) => {
      if (request.url === '/pack.zip') response.writeHead(302, { location: target }).end('moved '.repeat(100))
      else if (request.url === '/signed?a=1&b=%2F' && request.headers.host.startsWith('localhost')) response.end(made.pack)
      else response.writeHead(404).end()
    }
    const { results } = await run([download(made)])
    assert.deepEqual(results[0].result, [''])
    assert.equal((await run([confirm])).running, 2)
  },
  async 'a pack can add a class_name'() {
    const list = 'list=[{\n"base": &"RefCounted",\n"class": &"AddedLater",\n"icon": "",\n"is_abstract": false,\n"is_tool": false,\n"language": &"GDScript",\n"path": "res://dist/added.gd"\n}]\n'
    const files = [
      ['dist/added.gd', 'class_name AddedLater\nconst NUMBER := 2\n'],
      ['dist/code.gd', 'const VERSION := AddedLater.NUMBER\n'],
    ]
    for (const [cache, version] of [[[], undefined], [[['.godot/global_script_class_cache.cfg', list]], 2]]) {
      await get(release(2, { files: [...files, ...cache] }))
      const { start } = await run([], { check: false })
      assert.equal(start.state.running.version, 2)
      assert.equal(start.code ?? undefined, version)
      fs.rmSync(updaterFolder(), { recursive: true, force: true })
    }
  },
  async 'cancel ends the download and a new one works'() {
    const made = release(2)
    serve(made.pack, { slow: true })
    const { results } = await run([download(made, { cancel: true })])
    assert.deepEqual(results[0].result, ['cancelled'])
    assert.deepEqual(files(), [])
    assert.equal((await run()).running, 1)
    // The same app: cancel, and at once again.
    serve(made.pack, { slow: true, once: true })
    const again = await run([download(made, { cancel: true }), download(made)])
    assert.deepEqual(again.results.map(({ result }) => result), [['cancelled'], ['']])
    assert.equal((await run([confirm])).running, 2)
  },
  async 'a silent server ends as "network"'() {
    const made = release(2)
    serve(made.pack, { slow: true })
    const { results } = await run([download(made)])
    assert.deepEqual(results[0].result, ['network'])
    assert.deepEqual(files(), [])
  },
  async 'the app is killed during the download'() {
    const made = release(2)
    serve(made.pack, { slow: true })
    await run([download(made, { say: true })], { killOn: 'PROGRESS' })
    assert.deepEqual(files(), ['download.part'])
    assert.equal((await run()).running, 1)
    assert.deepEqual(files(), [])
    await update(2)
  },
  async 'a folder that cannot be written is "storage"'() {
    const made = release(2)
    serve(made.pack)
    fs.mkdirSync(updaterFolder(), { recursive: true })
    fs.chmodSync(updaterFolder(), 0o500)
    try {
      const { results } = await run([download(made)])
      assert.deepEqual(results[0].result, ['storage'])
    } finally {
      fs.chmodSync(updaterFolder(), 0o700)
    }
  },
  async 'no trial when it cannot be written down'() {
    await get(release(2))
    fs.chmodSync(updaterFolder(), 0o500)
    try {
      assert.equal((await run()).running, 1)
    } finally {
      fs.chmodSync(updaterFolder(), 0o700)
    }
    assert.equal((await run([confirm])).running, 2)
  },
  async 'changed files on the device are not used'() {
    const made = await update(2)
    const bytes = fs.readFileSync(packFile(made))
    bytes[1000] ^= 1
    fs.writeFileSync(packFile(made), bytes)
    assert.equal((await run()).running, 1)
    assert.deepEqual(files(), ['state.json'])
    await update(2)
    const state = path.join(updaterFolder(), 'state.json')
    const good = fs.readFileSync(state, 'utf-8')
    fs.writeFileSync(state, good.replace('\\"version\\":2', '\\"version\\":9'))
    assert.equal((await run()).running, 1)
    for (const text of ['', '{', '[]', '{"good":5,"next":{},"trying":true,"failures":{"2":"x"}}']) {
      fs.writeFileSync(state, text)
      assert.equal((await run()).running, 1)
    }
  },
  async 'a newer app wins and deletes its old packs'() {
    await update(5)
    install(config(5))
    assert.equal((await run()).running, 5)
    assert.deepEqual(files(), ['state.json'])
    await update(6)
    await get(release(7))
    install(config(10))
    assert.equal((await run()).running, 10)
    assert.deepEqual(files(), ['state.json'])
    assert.equal((await run([accepts(release(7))])).results[0], 'not-newer')
  },
  async 'another native part or a removed key ends the use of a pack'() {
    await update(2)
    install(config(1, { nativeId: 'cc33' }))
    assert.equal((await run()).running, 1)
    install(config(1))
    await update(2)
    install(config(1, { publicKeys: [newKey.publicKey] }))
    assert.equal((await run()).running, 1)
  },
  async 'only the keys of the installed app count'() {
    await get(release(2, { publicKeys: [strangeKey.publicKey] }))
    assert.equal((await run([confirm])).running, 2)
    const { running, results } = await run([accepts(release(3, { key: strangeKey })), accepts(release(3))])
    assert.equal(running, 2)
    assert.deepEqual(results, ['bad-signature', 'ok'])
    install(config(1, { publicKeys: [] }))
    const none = await run([accepts(release(3))])
    assert.equal(none.running, 1)
    assert.deepEqual(none.results, ['bad-signature'])
  },
  async 'without a valid settings file updates are off'() {
    for (const text of ['{}', 'x', JSON.stringify({ ...config(1), nativeId: '' })]) {
      fs.writeFileSync(path.join(project, 'vue_godot_update.json'), text)
      const { running, results } = await run([accepts(release(2))])
      assert.equal(running, 0)
      assert.deepEqual(results, ['other-native'])
    }
  },
}

/* --------------------------------------------------------------------- run */

fs.mkdirSync(project)
fs.cpSync(path.join(here, '../addon'), path.join(project, 'addons'), { recursive: true })
fs.copyFileSync(path.join(here, 'smoke.gd'), path.join(project, 'main.gd'))
fs.copyFileSync(path.join(here, 'probe.gd'), path.join(project, 'probe.gd'))
fs.writeFileSync(path.join(project, 'main.tscn'), '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n')
fs.writeFileSync(path.join(project, 'project.godot'), `config_version=5

[application]

config/name="${NAME}"
run/main_scene="res://main.tscn"
config/use_custom_user_dir=true
config/custom_user_dir_name="${NAME}"

[autoload]

VueGodotUpdater="*res://addons/vuegodot_updater/updater.gd"
Probe="*res://probe.gd"
`)

let failures = 0
try {
  install(config(1))
  await run()
  for (const [name, test] of Object.entries(cases)) {
    if (!name.includes(process.argv[2] ?? '')) continue
    fs.rmSync(updaterFolder(), { recursive: true, force: true })
    install(config(1))
    const start = Date.now()
    try {
      await test()
      console.log(`ok      ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`)
    } catch (error) {
      failures++
      console.log(`FAILED  ${name}\n${error.stack}`)
    }
  }
} finally {
  server.closeAllConnections()
  server.close()
  if (userFolder && path.basename(userFolder) === NAME) fs.rmSync(userFolder, { recursive: true, force: true })
  fs.rmSync(work, { recursive: true, force: true })
}
process.exitCode = failures > 0 ? 1 : 0
