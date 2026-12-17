// Headless stock-Godot smoke of the vuegodot_desktop add-on: the extension
// loads, registers its singleton and answers the calls that need no display.
// The Keychain round trip uses a test service name and removes its entry.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { staleFrameworks } from './lib/frameworks.mjs'
import { installAddon, packageRoot, requireGodotExecutable } from './lib/godot.mjs'
import { runGodotAppKitCheck } from './check-godot-appkit.mjs'
import { runAudioBlocksCheck } from './check-audio-blocks.mjs'
import { runCaptureImageCheck } from './check-capture-image.mjs'
import { runMicStreamCheck } from './check-mic-stream.mjs'
import { runSpacePlacementCheck } from './check-space-placement.mjs'

// The Keychain round trip runs through the asynchronous API: each call must
// return its request id at once, and the main loop must keep iterating while
// the request runs (VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS stands in for an
// open "allow access" prompt). A request without interaction on the test
// service of VUEGODOT_DESKTOP_TEST_KEYCHAIN_INTERACTION is answered as one
// that would need a prompt: it must report interaction_required, and with
// interaction allowed it must run again.
const smokeScript = `extends SceneTree

const INTERACTION_SERVICE := "org.vuegodot.desktop.smoke.interaction"

var report := {}
var d: Object
var results := {}
var frames := 0

func _init() -> void:
	report["has_singleton"] = Engine.has_singleton("VueGodotDesktop")
	if not report["has_singleton"]:
		finish()
		return
	d = Engine.get_singleton("VueGodotDesktop")
	report["version"] = d.get_version()
	report["platform"] = d.get_platform()
	report["computer_name_length"] = d.get_computer_name().length()
	report["features"] = d.get_supported_features()
	report["policy"] = d.get_activation_policy()
	report["launch"] = d.get_launch_info()
	report["hotkeys"] = d.hotkey_count()
	# The system-shortcut check needs no window: an unknown key, a free
	# combination, and Control+Space (taken when input-source switching is on).
	report["hotkey_check_unknown"] = d.hotkey_check("Nope", 2)
	report["hotkey_check_free"] = d.hotkey_check("F19", 10)
	report["hotkey_check_ctrl_space"] = d.hotkey_check("Space", 2)
	# The Screen Recording status is read without a prompt; no picture is taken.
	report["screen_capture_status"] = d.screen_capture_status()
	report["screen_state"] = d.get_screen_state()
	# The capture start refuses without the permission and opens no device
	# (VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS=denied stands in for a refusal).
	report["microphone_capture_refused"] = d.microphone_capture_start({"block_ms": 20})
	report["microphone_capture_state"] = d.microphone_capture_state()
	report["login_item"] = d.login_item_status()
	report["microphone"] = d.microphone_status()
	report["invalid_window"] = d.order_out_window(12345)
	report["invalid_window_number"] = d.get_window_number(12345)
	report["invalid_window_nonactivating"] = d.is_window_nonactivating(12345)
	report["invalid_window_appearance"] = d.get_window_appearance(12345)
	report["invalid_window_placement"] = d.get_window_space_placement(12345)
	d.keychain_result.connect(func(id: int, result: Dictionary) -> void: results[id] = result)
	keychain_round_trip.call_deferred()

func _process(_delta: float) -> bool:
	frames += 1
	return false

func request(label: String, id: int) -> Dictionary:
	var started := frames
	var started_ms := Time.get_ticks_msec()
	while not results.has(id):
		if Time.get_ticks_msec() - started_ms > 60000:
			return { "ok": false, "error": "no keychain_result within 60 s" }
		await process_frame
	var result: Dictionary = results[id]
	result["frames_while_pending"] = frames - started
	result["ms"] = Time.get_ticks_msec() - started_ms
	report[label] = result
	return result

func keychain_round_trip() -> void:
	var service := "org.vuegodot.desktop.smoke.%d" % OS.get_process_id()
	var before := Time.get_ticks_usec()
	var set_id: int = d.keychain_set_async(service, "smoke", "value-1 \\u2713")
	report["keychain_call_usec"] = Time.get_ticks_usec() - before
	report["keychain_request_id"] = set_id
	if set_id == 0:
		finish()
		return
	await request("keychain_set", set_id)
	await request("keychain_get", d.keychain_get_async(service, "smoke"))
	await request("keychain_delete", d.keychain_delete_async(service, "smoke"))
	await request("keychain_after", d.keychain_get_async(service, "smoke"))
	await request("keychain_no_interaction", d.keychain_get_async(INTERACTION_SERVICE, "smoke", false))
	await request("keychain_interaction_allowed", d.keychain_get_async(INTERACTION_SERVICE, "smoke", true))
	finish()

func finish() -> void:
	print("VGD_SMOKE " + JSON.stringify(report))
	quit()
`

// The microphone capture end to end without a device: the add-on's test
// source (VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE=1) feeds the same stream,
// queue and restart code as AVAudioEngine's tap, on its own thread.
// - steady: a queue of 100 ms that is not read for 0.6 s keeps the newest 5
//   blocks, counts the dropped ones, and woke the app once;
// - change: 48 kHz interleaved stereo, a device change to 16 kHz mono, then
//   no device: blocks, device-changed, blocks, device-lost, in that order,
//   and afterwards nothing is left running (listener, App Nap activity);
// - stale: a late configuration change of a stopped session's source does
//   not restart the next session.
const captureScript = `extends SceneTree

var d: Object
var report := {}
var ready_signals := 0

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	d.microphone_capture_ready.connect(func(_session: int) -> void: ready_signals += 1)
	run.call_deferred()

func runs(items: Array) -> Array:
	var out := []
	for item in items:
		var key := ""
		if item["kind"] == "block":
			key = "block %d %d" % [int(item["sample_rate"]), int(item["frame_count"])]
		else:
			key = "%s %d %d" % [item["event"], int(item["sample_rate"]), int(item["block_frames"])]
		if out.size() > 0 and out[-1]["key"] == key:
			out[-1]["count"] += 1
		else:
			out.append({"key": key, "count": 1})
	return out

func run() -> void:
	var steady: Dictionary = d.microphone_capture_start({"block_ms": 20, "max_queue_ms": 100, "test_fake": "steady"})
	report["steady_start"] = steady
	report["steady_running"] = d.microphone_capture_state()
	await create_timer(0.6).timeout
	report["steady_ready_signals"] = ready_signals
	var drained: Dictionary = d.microphone_capture_drain(int(steady.get("session", 0)))
	var gaps := []
	var levels := []
	var sizes := []
	for item in drained["items"]:
		gaps.append(int(item.get("dropped_before", -1)))
		levels.append(snappedf(float(item.get("rms", 0)), 0.001))
		sizes.append(item["frames"].size() if item.has("frames") else -1)
	report["steady_drain"] = {"items": drained["items"].size(), "dropped": drained["dropped"], "gaps": gaps, "levels": levels, "sizes": sizes}
	d.microphone_capture_stop()
	report["steady_after_stop"] = d.microphone_capture_state()

	var change: Dictionary = d.microphone_capture_start({"block_ms": 20, "max_queue_ms": 4000, "test_fake": "change"})
	var session := int(change.get("session", 0))
	var items := []
	var waited := 0.0
	while waited < 3.0:
		await create_timer(0.05).timeout
		waited += 0.05
		items.append_array(d.microphone_capture_drain(session)["items"])
		if items.size() > 0 and items[-1]["kind"] == "event" and items[-1]["event"] != "device-changed":
			break
	report["change_runs"] = runs(items)
	report["change_after"] = d.microphone_capture_state()

	var stale: Dictionary = d.microphone_capture_start({"block_ms": 20, "test_fake": "stale"})
	d.microphone_capture_stop()
	var next: Dictionary = d.microphone_capture_start({"block_ms": 20, "test_fake": "steady"})
	await create_timer(0.8).timeout
	report["stale_runs"] = runs(d.microphone_capture_drain(int(next.get("session", 0)))["items"])
	report["stale_sessions"] = [stale.get("session", 0), next.get("session", 0)]
	d.microphone_capture_stop()
	print("VGD_CAPTURE " + JSON.stringify(report))
	quit()
`

const DOUBLE_LOAD = /already registered/i
const KEYCHAIN_TEST_DELAY_MS = 400

/**
 * A stand-alone app keeps node_modules inside its Godot project. With the
 * packed @vue-godot/desktop there (and no .gdignore), Godot must still load
 * the add-on once: the package carries no .gdextension.
 */
export function runPackedPackageSmoke(executable) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-node-modules-'))
  try {
    const project = path.join(root, 'project')
    const packDir = path.join(root, 'pack')
    fs.mkdirSync(packDir, { recursive: true })
    const pack = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--ignore-scripts', '--pack-destination', packDir], {
      cwd: packageRoot,
      encoding: 'utf-8',
    })
    if (pack.status !== 0) throw new Error(`npm pack failed:\n${pack.stderr}`)
    const tarball = path.join(packDir, pack.stdout.trim().split('\n').at(-1))
    const target = path.join(project, 'node_modules/@vue-godot')
    fs.mkdirSync(target, { recursive: true })
    const untar = spawnSync('tar', ['-xzf', tarball, '-C', target], { encoding: 'utf-8' })
    if (untar.status !== 0) throw new Error(`tar failed: ${untar.stderr}`)
    fs.renameSync(path.join(target, 'package'), path.join(target, 'desktop'))
    fs.writeFileSync(path.join(project, 'project.godot'), 'config_version=5\n\n[application]\nconfig/name="NodeModulesInsideProject"\n')
    fs.writeFileSync(
      path.join(project, 'check.gd'),
      'extends SceneTree\n\nfunc _init() -> void:\n\tprint("VGD_PACKED singleton=%s" % Engine.has_singleton("VueGodotDesktop"))\n\tquit()\n',
    )
    installAddon(project)
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    const outputs = []
    for (const args of [['--import'], ['--script', 'res://check.gd']]) {
      const run = spawnSync(executable, godotCommandArguments(['--headless', '--path', project, ...args]), {
        encoding: 'utf-8',
        timeout: 180_000,
      })
      outputs.push(`${run.stdout ?? ''}${run.stderr ?? ''}`)
    }
    const output = outputs.join('\n')
    const extensionList = fs.readFileSync(path.join(project, '.godot/extension_list.cfg'), 'utf-8')
    return {
      singleton: output.includes('VGD_PACKED singleton=true'),
      doubleLoad: DOUBLE_LOAD.test(output),
      extensionsListed: extensionList.trim().split('\n'),
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function runNativeSmoke() {
  const { executable, version } = requireGodotExecutable()
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-native-smoke-'))
  try {
    fs.writeFileSync(
      path.join(project, 'project.godot'),
      'config_version=5\n\n[application]\nconfig/name="VueGodotDesktopSmoke"\n',
    )
    fs.writeFileSync(path.join(project, 'smoke.gd'), smokeScript)
    fs.writeFileSync(path.join(project, 'capture.gd'), captureScript)
    installAddon(project)
    // Listing the extension before the first import avoids a Godot 4.8 crash
    // when the editor quits after discovering a new GDExtension.
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    const importRun = spawnSync(
      executable,
      godotCommandArguments(['--headless', '--path', project, '--import']),
      { encoding: 'utf-8', timeout: 180_000 },
    )
    if (importRun.status !== 0) throw new Error(`Import failed:\n${importRun.stdout}${importRun.stderr}`)
    const result = spawnSync(
      executable,
      godotCommandArguments(['--headless', '--path', project, '--script', 'res://smoke.gd']),
      {
        encoding: 'utf-8',
        timeout: 120_000,
        env: {
          ...process.env,
          VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS: String(KEYCHAIN_TEST_DELAY_MS),
          VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS: 'denied',
          VUEGODOT_DESKTOP_TEST_KEYCHAIN_INTERACTION: 'org.vuegodot.desktop.smoke.interaction',
        },
      },
    )
    const capture = process.platform === 'darwin' ? runCaptureSmoke(executable, project) : { skipped: true, failures: [] }
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const line = output.split('\n').find((entry) => entry.startsWith('VGD_SMOKE '))
    if (!line) throw new Error(`No smoke report:\n${output}`)
    const report = JSON.parse(line.slice('VGD_SMOKE '.length))
    const failures = []
    if (!report.has_singleton) failures.push('singleton VueGodotDesktop missing')
    if (process.platform === 'darwin') {
      if (report.platform !== 'macos') failures.push(`platform ${report.platform}`)
      if (!(report.computer_name_length > 0)) failures.push('computer name empty')
    }
    if (report.invalid_window_number !== 0) failures.push(`window number of an invalid handle: ${report.invalid_window_number}`)
    if (report.invalid_window_nonactivating !== false) failures.push('invalid handle reported non-activating')
    if (report.invalid_window_appearance?.found !== false) failures.push('appearance of an invalid handle')
    if (report.invalid_window_placement?.found !== false) failures.push('Space placement of an invalid handle')
    if (process.platform === 'darwin') {
      if (typeof report.screen_capture_status?.supported !== 'boolean') failures.push(`screen_capture_status: ${JSON.stringify(report.screen_capture_status)}`)
      if (typeof report.screen_state?.locked !== 'boolean' || typeof report.screen_state?.displays_asleep !== 'boolean') failures.push(`screen state: ${JSON.stringify(report.screen_state)}`)
      if (report.microphone_capture_refused?.error !== 'not-granted') failures.push(`microphone capture start without permission: ${JSON.stringify(report.microphone_capture_refused)}`)
      if (report.microphone_capture_state?.running !== false) failures.push('microphone capture running after a refusal')
      if (report.screen_capture_status?.requested !== false) failures.push('screen capture: requested without a request')
      if (report.hotkey_check_unknown?.error !== 'unknown-key') failures.push(`hotkey_check unknown key: ${JSON.stringify(report.hotkey_check_unknown)}`)
      if (report.hotkey_check_free?.ok !== true) failures.push(`hotkey_check Cmd+Ctrl+F19: ${JSON.stringify(report.hotkey_check_free)}`)
      if (report.invalid_window !== false) failures.push('invalid window handle accepted')
      if (!(report.keychain_request_id > 0)) failures.push(`keychain request id ${report.keychain_request_id}`)
      // The call only queues the request; the test delay alone is 400 ms.
      if (!(report.keychain_call_usec < 50_000)) failures.push(`keychain_set_async took ${report.keychain_call_usec} us`)
      // Without interaction: no prompt, the result says a prompt is needed.
      const noInteraction = report.keychain_no_interaction
      if (noInteraction?.ok !== false || noInteraction?.interaction_required !== true || noInteraction?.code !== -25308) {
        failures.push(`keychain without interaction: ${JSON.stringify(noInteraction)}`)
      }
      if (!report.features?.includes('keychain-interaction-control')) failures.push('feature keychain-interaction-control missing')
    }
    // CI runners may have no unlocked login keychain: VGD_SMOKE_SKIP_KEYCHAIN=1 skips the item checks.
    if (process.platform === 'darwin' && process.env.VGD_SMOKE_SKIP_KEYCHAIN !== '1') {
      if (!report.keychain_set?.ok) failures.push(`keychain_set ${JSON.stringify(report.keychain_set)}`)
      if (report.keychain_get?.value !== 'value-1 ✓') failures.push(`keychain_get ${JSON.stringify(report.keychain_get)}`)
      if (!report.keychain_delete?.deleted) failures.push('keychain_delete did not delete')
      if (report.keychain_after?.found !== false) failures.push('keychain entry left behind')
      // Interaction allowed: the request ran again (the item does not exist).
      const allowed = report.keychain_interaction_allowed
      if (allowed?.ok !== true || allowed?.found !== false || allowed?.interaction_required !== false) {
        failures.push(`keychain with interaction allowed: ${JSON.stringify(allowed)}`)
      }
      for (const label of ['keychain_set', 'keychain_get', 'keychain_delete', 'keychain_after']) {
        // The main loop kept running while the request waited on its queue.
        if (!(report[label]?.frames_while_pending >= 5)) failures.push(`${label}: ${report[label]?.frames_while_pending} frames while pending`)
      }
    }
    failures.push(...capture.failures.map((failure) => `capture: ${failure}`))
    report.capture = capture.report
    return { version, report, failures }
  } finally {
    fs.rmSync(project, { recursive: true, force: true })
  }
}

function runCaptureSmoke(executable, project) {
  const run = spawnSync(executable, godotCommandArguments(['--headless', '--path', project, '--script', 'res://capture.gd']), {
    encoding: 'utf-8',
    timeout: 120_000,
    env: { ...process.env, VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE: '1', VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS: 'granted' },
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const line = output.split('\n').find((entry) => entry.startsWith('VGD_CAPTURE '))
  if (!line) return { failures: [`no capture report:\n${output.slice(-3000)}`] }
  const report = JSON.parse(line.slice('VGD_CAPTURE '.length))
  const failures = []
  const steady = report.steady_drain
  if (report.steady_start?.ok !== true || report.steady_start?.queue_blocks !== 5) failures.push(`steady start: ${JSON.stringify(report.steady_start)}`)
  if (report.steady_running?.app_nap_suppressed !== true || report.steady_running?.listening_default_device !== true) {
    failures.push(`while running: ${JSON.stringify(report.steady_running)}`)
  }
  // 0.6 s of 20 ms blocks into a queue of 5: the newest 5, the rest dropped, one wake-up.
  if (steady?.items !== 5) failures.push(`steady: ${steady?.items} blocks kept, expected 5`)
  if (!(steady?.dropped >= 15) || steady?.gaps?.[0] !== steady?.dropped || steady?.gaps?.slice(1).some((gap) => gap !== 0)) {
    failures.push(`steady drops: ${JSON.stringify(steady)}`)
  }
  if (report.steady_ready_signals !== 1) failures.push(`${report.steady_ready_signals} wake-ups while not drained, expected 1`)
  if (!steady?.sizes?.every((size) => size === 960)) failures.push(`steady block sizes ${JSON.stringify(steady?.sizes)}`)
  if (!steady?.levels?.every((level) => Math.abs(level - 0.177) < 0.01)) failures.push(`steady levels ${JSON.stringify(steady?.levels)}`)
  for (const [label, state] of [['after stop', report.steady_after_stop], ['after device-lost', report.change_after]]) {
    if (state?.running !== false || state?.listening_default_device !== false || state?.app_nap_suppressed !== false) {
      failures.push(`${label}: ${JSON.stringify(state)}`)
    }
  }
  const keys = (report.change_runs ?? []).map((entry) => entry.key)
  const expected = ['block 48000 960', 'device-changed 16000 320', 'block 16000 320', 'device-lost 0 0']
  if (JSON.stringify(keys) !== JSON.stringify(expected)) failures.push(`change order: ${JSON.stringify(report.change_runs)}`)
  const staleKeys = (report.stale_runs ?? []).map((entry) => entry.key)
  if (JSON.stringify(staleKeys) !== JSON.stringify(['block 48000 960'])) failures.push(`stale notification changed the next session: ${JSON.stringify(report.stale_runs)}`)
  return { report, failures }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { version, report, failures } = runNativeSmoke()
    const packed = runPackedPackageSmoke(requireGodotExecutable().executable)
    if (!packed.singleton) failures.push('packed package: singleton missing')
    if (packed.doubleLoad) failures.push('packed package: Godot loaded the extension twice')
    if (packed.extensionsListed.length !== 1) failures.push(`packed package: extensions ${packed.extensionsListed.join(', ')}`)
    // Non-activating windows and the launch guard on real AppKit (no window is shown).
    const godotAppKit = process.platform === 'darwin' ? runGodotAppKitCheck() : { ok: true, skipped: true }
    if (!godotAppKit.ok) failures.push(`godot appkit: ${godotAppKit.failures.join('; ')}`)
    // The framework plist carries the package version (an incremental build rewrites it).
    if (process.platform === 'darwin') {
      const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf-8')).version
      for (const stale of staleFrameworks(path.join(packageRoot, 'addon/vuegodot_desktop/bin'), 'vuegodot_desktop', version)) {
        failures.push(`framework ${stale.framework}: Info.plist version ${stale.version}, package ${version}`)
      }
    }
    // Placement of all-Spaces windows on the active Space (fake windows, virtual clock).
    const spacePlacement = process.platform === 'darwin' ? runSpacePlacementCheck() : { ok: true, skipped: true }
    if (!spacePlacement.ok) failures.push(`space placement: ${spacePlacement.failures.join('; ')}`)
    // Capture image steps on synthetic pictures: size, brightness grid, change, encoding and their cost.
    const captureImage = process.platform === 'darwin' ? runCaptureImageCheck() : { ok: true, skipped: true }
    if (!captureImage.ok) failures.push(`capture image: ${captureImage.failures.join('; ')}`)
    // Microphone blocks and levels from a fake source.
    const audioBlocks = process.platform === 'darwin' ? runAudioBlocksCheck() : { ok: true, skipped: true }
    if (!audioBlocks.ok) failures.push(`audio blocks: ${audioBlocks.failures.join('; ')}`)
    // The capture's queue between the tap thread and the main thread, also under ThreadSanitizer.
    const micStream = process.platform === 'darwin' ? runMicStreamCheck() : { ok: true, skipped: true }
    if (!micStream.ok) failures.push(`mic stream: ${micStream.failures.join('; ')}`)
    console.log(
      JSON.stringify(
        { godot: version, ...report, packedPackageInsideProject: packed, godotAppKit, spacePlacement, captureImage, audioBlocks, micStream },
        null,
        2,
      ),
    )
    if (failures.length) {
      console.error(`[smoke-native] failed: ${failures.join('; ')}`)
      process.exit(1)
    }
    console.log('[smoke-native] ok')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
