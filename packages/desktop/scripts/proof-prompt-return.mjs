// Screen proof of prompt_return.h, without input: does an accessory app get
// the front back when a system-prompt-like window closes?
//
// 1. A Godot app with the add-on (activation policy "accessory") is launched
//    through Launch Services and becomes the front app with one small window.
// 2. It starts one Keychain read that the add-on treats as one that needs a
//    prompt (VUEGODOT_DESKTOP_TEST_KEYCHAIN_PROMPT=1) and holds for 4 s
//    (VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS); the item does not exist, so
//    macOS shows no real prompt. The add-on takes the regular policy first.
// 3. Then an LSUIElement stand-in (like SecurityAgent) takes the front with a
//    small window and quits 1.5 s later.
// 4. An observer records every app activation and active-Space change.
// Pass: after the stand-in quits the Godot app is the front app again and the
// Space did not change. `--control` turns prompt_foreground_return off: then
// macOS should give the front to the most recent regular app (with a browser
// in full screen on its own Space, the Space changes: the defect).
//
// It shows two windows, so it runs only in a slot: --slot is required. At the
// end it puts the front app back and quits everything it started.
//
//   node scripts/proof-prompt-return.mjs --slot [--control]
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, requireGodotExecutable } from './lib/godot.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const control = process.argv.includes('--control')
// --regular: the app has the regular policy from the start (it is a foreground
// app while it is front), instead of switching only when the prompt shows.
const regular = process.argv.includes('--regular')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const proofScript = `extends SceneTree

var d

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	_run()

func _run() -> void:
	var waited := 0.0
	while not d.is_app_active() and waited < 6.0:
		await create_timer(0.1).timeout
		waited += 0.1
	var handle = DisplayServer.window_get_native_handle(DisplayServer.WINDOW_HANDLE, 0)
	print("VGD_PROOF ready " + JSON.stringify({"pid": OS.get_process_id(), "state": d.get_prompt_return_state(), "on_active_space": d.is_window_on_active_space(handle)}))
	if not d.is_app_active():
		print("VGD_PROOF stop not-active")
		quit(2)
		return
	d.keychain_get_async("org.vuegodot.proof.prompt-return", "absent")
	print("VGD_PROOF keychain-started")
	var last := ""
	var t := 0.0
	while t < 12.0:
		var state = d.get_prompt_return_state()
		var key := JSON.stringify(state)
		if key != last:
			print("VGD_PROOF state " + JSON.stringify({"t": snappedf(t, 0.1), "state": state}))
			last = key
		await create_timer(0.1).timeout
		t += 0.1
	print("VGD_PROOF done " + JSON.stringify({"state": d.get_prompt_return_state(), "on_active_space": d.is_window_on_active_space(handle)}))
	quit(0)
`

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf-8', ...options })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function buildHelpers(dir) {
  const binary = path.join(dir, 'prompt-return')
  run('swiftc', ['-O', path.join(here, 'proof/prompt-return.swift'), '-o', binary])
  const bundle = path.join(dir, 'PromptStandIn.app')
  fs.mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true })
  fs.copyFileSync(binary, path.join(bundle, 'Contents/MacOS/prompt-return'))
  fs.writeFileSync(
    path.join(bundle, 'Contents/Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.vuegodot.proof.prompt-stand-in</string>
<key>CFBundleExecutable</key><string>prompt-return</string>
<key>CFBundleName</key><string>PromptStandIn</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
`,
  )
  run('codesign', ['--force', '-s', '-', bundle])
  return { binary, bundle }
}

function makeProject(dir) {
  const project = path.join(dir, 'project')
  fs.mkdirSync(project)
  fs.writeFileSync(
    path.join(project, 'project.godot'),
    `config_version=5

[application]
config/name="PromptReturnProof"

[display]
window/size/viewport_width=360
window/size/viewport_height=160

[vue_godot_desktop]
macos/activation_policy="${regular ? 'regular' : 'accessory'}"
macos/prompt_foreground_return=${control ? 'false' : 'true'}
`,
  )
  fs.writeFileSync(path.join(project, 'proof.gd'), proofScript)
  installAddon(project)
  fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
  fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
  return project
}

async function main() {
  if (!process.argv.includes('--slot')) {
    console.error('[proof-prompt-return] shows windows and changes the front app: run it only in a slot (--slot).')
    process.exit(1)
  }
  if (process.platform !== 'darwin') throw new Error('macOS only')
  const { executable } = requireGodotExecutable()
  const godotApp = executable.replace(/\/Contents\/MacOS\/[^/]+$/, '')
  if (!godotApp.endsWith('.app')) throw new Error(`Godot is not inside an app bundle: ${executable}`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-prompt-return-'))
  const events = []
  let observer = null
  let godotPid = 0
  let frontBefore = null
  let fullScreenBefore = null
  try {
    const { binary, bundle } = buildHelpers(dir)
    const project = makeProject(dir)
    spawnSync(executable, godotCommandArguments(['--headless', '--path', project, '--import']), { timeout: 180_000 })

    // Precondition: another app's full-screen Space is the visible one.
    const before = JSON.parse(run(binary, ['fullscreen']).trim())
    if (before.locked === true) {
      console.log(JSON.stringify({ stopped: 'the screen is locked: nothing launched', before }, null, 2))
      process.exitCode = 5
      return
    }
    if (process.argv.includes('--require-fullscreen') && before.state.visible !== true) {
      console.log(JSON.stringify({ stopped: 'no full-screen Space is visible: nothing launched, nothing sent', before }, null, 2))
      process.exitCode = 5
      return
    }
    fullScreenBefore = before
    observer = spawn(binary, ['observe'], { stdio: ['pipe', 'pipe', 'inherit'] })
    let observerBuffer = ''
    observer.stdout.on('data', (chunk) => {
      observerBuffer += chunk
      let index
      while ((index = observerBuffer.indexOf('\n')) >= 0) {
        const line = observerBuffer.slice(0, index)
        observerBuffer = observerBuffer.slice(index + 1)
        if (line.trim()) events.push(JSON.parse(line))
      }
    })
    while (!events.some((event) => event.event === 'start')) await wait(50)
    frontBefore = events[0].front

    // Through Launch Services: Godot's start-without-Launch-Services activation
    // (which would make the process a regular app) does not run.
    const log = path.join(dir, 'godot.log')
    fs.writeFileSync(log, '')
    run('open', [
      '-n',
      '-a',
      godotApp,
      '--stdout',
      log,
      '--stderr',
      log,
      '--env',
      'VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS=4000',
      // Every Keychain request is treated as one that needs a prompt: the
      // add-on switches before it (the item does not exist; no real prompt).
      '--env',
      'VUEGODOT_DESKTOP_TEST_KEYCHAIN_PROMPT=1',
      '--args',
      '--path',
      project,
      '--script',
      'res://proof.gd',
    ])
    const lines = []
    let standInAt = 0
    let offset = 0
    let partial = ''
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline) {
      const text = fs.readFileSync(log, 'utf-8')
      const fresh = partial + text.slice(offset)
      offset = text.length
      const parts = fresh.split('\n')
      partial = parts.pop() ?? '' // an incomplete last line waits for the next read
      for (const line of parts) {
        lines.push(line)
        if (!line.startsWith('VGD_PROOF ')) continue
        const [, kind, ...rest] = line.split(' ')
        if (kind === 'ready') godotPid = JSON.parse(rest.join(' ')).pid
        // The stand-in prompt opens once the app took the regular policy
        // for the request (the add-on switches before a prompt can show).
        const switched = kind === 'state' && JSON.parse(rest.join(' ')).state?.switched === true
        const startStandIn = regular || control ? kind === 'keychain-started' : switched
        if (startStandIn && !standInAt) {
          standInAt = Date.now() / 1000
          run('open', ['-n', bundle, '--args', 'stand-in', '1.5'])
        }
      }
      if (lines.some((line) => line.startsWith('VGD_PROOF done') || line.startsWith('VGD_PROOF stop'))) break
      await wait(100)
    }
    const proofLines = lines.filter((line) => line.startsWith('VGD_PROOF '))
    const standIn = events.find((event) => event.event === 'activate' && event.app.bundle === 'org.vuegodot.proof.prompt-stand-in')
    const after = standIn ? events.filter((event) => event.t > standIn.t) : []
    const frontAfter = after.find((event) => event.event === 'activate')?.app ?? null
    const spaceChanges = events.filter((event) => event.event === 'space' && standInAt && event.t >= standInAt).length
    const report = {
      control,
      regular,
      fullScreenBefore,
      fullScreenAfter: JSON.parse(run(binary, ['fullscreen']).trim()),
      frontBefore,
      godotPid,
      standInTookFront: Boolean(standIn),
      frontAfterStandIn: frontAfter,
      spaceChanges,
      events: events.map((event) => ({ t: Number((event.t - (events[0]?.t ?? 0)).toFixed(2)), event: event.event, app: event.app?.bundle ?? event.front?.bundle, fullscreen: event.fullscreen?.visible })),
      proof: proofLines,
    }
    const backToGodot = frontAfter?.pid === godotPid
    report.pass = control ? !backToGodot : Boolean(standIn) && backToGodot && spaceChanges === 0
    report.backToApp = backToGodot
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.pass ? 0 : 1
  } finally {
    // Put the user's front app back, then quit what this run started.
    if (godotPid) spawnSync('kill', [String(godotPid)])
    if (observer) {
      // Through Launch Services, as a Dock click: also back to its full-screen Space.
      if (frontBefore?.bundle) spawnSync('open', ['-b', frontBefore.bundle])
      else if (frontBefore?.pid) observer.stdin.write(`activate ${frontBefore.pid}\n`)
      await wait(1500)
      observer.stdin.write('quit\n')
      observer.stdin.end()
    }
    spawnSync('pkill', ['-f', 'PromptStandIn.app/Contents/MacOS/prompt-return'])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
