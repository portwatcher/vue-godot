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
import { runInputPanelCheck } from './check-input-panel.mjs'
import { runTrayIconCheck } from './check-tray-icon.mjs'
import { runAudioBlocksCheck } from './check-audio-blocks.mjs'
import { runCaptureImageCheck } from './check-capture-image.mjs'
import { runEarlyInputCheck } from './check-early-input.mjs'
import { runWindowsPictureCheck } from './check-windows-picture.mjs'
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
	# The list of the microphones needs no permission, and opens nothing. No name goes into the report.
	var list_started := Time.get_ticks_usec()
	var microphones: Array = d.microphone_devices()
	report["microphone_list_usec"] = Time.get_ticks_usec() - list_started
	report["microphone_count"] = microphones.size()
	report["microphones_wrong"] = microphones.filter(func(one: Dictionary) -> bool:
		return one.size() != 2 or one["id"].length() != 64 or one["name"].is_empty()).size()
	report["microphone_list_again"] = d.microphone_devices() == microphones
	report["microphone_capture_state"] = d.microphone_capture_state()
	report["login_item"] = d.login_item_status()
	report["microphone"] = d.microphone_status()
	report["invalid_window"] = d.order_out_window(12345)
	report["invalid_window_number"] = d.get_window_number(12345)
	report["invalid_window_nonactivating"] = d.is_window_nonactivating(12345)
	report["invalid_window_appearance"] = d.get_window_appearance(12345)
	report["invalid_window_placement"] = d.get_window_space_placement(12345)
	report["tray_template_headless"] = d.set_status_indicator_template({"template": true})
	report["has_window_minimized_signal"] = d.has_signal("window_minimized_changed")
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
// queue, wake-up and restart code as AVAudioEngine's tap, on its own thread.
// The script reads as an app does: on each microphone_capture_ready signal.
// - burst: 600 ms of audio at once into a 100 ms queue that is not read:
//   exactly the newest 5 blocks, 25 dropped and reported on the first, one
//   wake-up;
// - follow: a stopped session's late wake-up does not reach the app, and the
//   next session wakes the app again after every read;
// - change: 48 kHz float, 4 channels, then 16 kHz 16-bit interleaved stereo,
//   then no device: blocks, device-changed, blocks, device-lost, and nothing
//   left running afterwards;
// - restale: a late change notification of the replaced device (same
//   session) does not restart the new one;
// - lateformat: an unreadable late buffer of the replaced device does not
//   end the new one;
// - badformat: unreadable buffers end the capture with unsupported-format;
// - stale: a late change notification of an ended session does not restart
//   the next one;
// - async: the start returns at once while the device takes 400 ms to open;
//   a stop during that open ends with the source closed and the answer
//   "stopped"; a second start during a start gives one capture;
// - after every stop the state reports the stopped capture at once (no
//   device), and the listener and the App Nap activity go within 1 s.
const captureScript = `extends SceneTree

var d: Object
var report := {}
var ready_by_session := {}
var follow_session := 0
var followed := []
var drains := 0
var answers := {}

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	d.microphone_capture_ready.connect(on_ready)
	d.microphone_capture_started.connect(func(session: int, result: Dictionary) -> void:
		if not answers.has(session):
			answers[session] = []
		answers[session].append(result))
	run.call_deferred()

func answered(session: int) -> Dictionary:
	var waited := 0.0
	while not answers.has(session) and waited < 5.0:
		await create_timer(0.02).timeout
		waited += 0.02
	return answers[session][0] if answers.has(session) else {"ok": false, "error": "no answer"}

# The state right after a stop, and once the add-on's queue has released all.
func stopped() -> Dictionary:
	d.microphone_capture_stop()
	var at_once: Dictionary = d.microphone_capture_state()
	var waited := 0.0
	var later: Dictionary = d.microphone_capture_state()
	while (later["listening_default_device"] or later["app_nap_suppressed"]) and waited < 1.0:
		await create_timer(0.02).timeout
		waited += 0.02
		later = d.microphone_capture_state()
	return {"at_once": at_once, "later": later}

func on_ready(session: int) -> void:
	ready_by_session[session] = int(ready_by_session.get(session, 0)) + 1
	if follow_session != 0 and session == follow_session:
		drains += 1
		followed.append_array(d.microphone_capture_drain(session)["items"])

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
			out[-1]["rms"] += float(item.get("rms", 0))
		else:
			out.append({"key": key, "count": 1, "rms": float(item.get("rms", 0)), "error": item.get("error", "")})
	for entry in out:
		entry["rms"] = snappedf(entry["rms"] / entry["count"], 0.001)
	return out

# Reads like an app: what came before (a wake-up stays pending until a read),
# then on each wake-up.
func follow(session: int, seconds: float) -> Array:
	follow_session = session
	followed = d.microphone_capture_drain(session)["items"]
	drains = 0
	var waited := 0.0
	while waited < seconds:
		await create_timer(0.05).timeout
		waited += 0.05
		if followed.size() > 0 and followed[-1]["kind"] == "event" and followed[-1]["event"] != "device-changed":
			break
	follow_session = 0
	return followed

func start(options: Dictionary) -> int:
	var session := int(d.microphone_capture_start(options).get("session", 0))
	await answered(session)
	return session

func run() -> void:
	var burst: Dictionary = d.microphone_capture_start({"block_ms": 20, "max_queue_ms": 100, "test_fake": "burst"})
	var burst_session := int(burst.get("session", 0))
	report["burst_start"] = burst
	report["burst_answer"] = await answered(burst_session)
	report["burst_running"] = d.microphone_capture_state()
	var waited := 0.0
	while waited < 5.0 and int(d.microphone_capture_state().get("dropped", 0)) < 25:
		await create_timer(0.05).timeout
		waited += 0.05
	await create_timer(0.2).timeout
	report["burst_ready"] = int(ready_by_session.get(burst_session, 0))
	var drained: Dictionary = d.microphone_capture_drain(burst_session)
	var gaps := []
	var levels := []
	var sizes := []
	for item in drained["items"]:
		gaps.append(int(item.get("dropped_before", -1)))
		levels.append(snappedf(float(item.get("rms", 0)), 0.001))
		sizes.append(item["frames"].size() if item.has("frames") else -1)
	report["burst_drain"] = {"items": drained["items"].size(), "dropped": drained["dropped"], "gaps": gaps, "levels": levels, "sizes": sizes}
	report["burst_after_stop"] = await stopped()

	var old := await start({"block_ms": 20, "test_fake": "latewake"})
	d.microphone_capture_stop()
	var next := await start({"block_ms": 20, "test_fake": "steady"})
	ready_by_session.erase(old)
	var items := await follow(next, 0.8)
	report["follow"] = {"drains": drains, "blocks": items.size(), "late_ready_of_old": int(ready_by_session.get(old, 0))}
	d.microphone_capture_stop()

	var change := await start({"block_ms": 20, "max_queue_ms": 4000, "test_fake": "change"})
	report["change_runs"] = runs(await follow(change, 3.0))
	report["change_after"] = d.microphone_capture_state()

	for mode in ["restale", "lateformat"]:
		var session := await start({"block_ms": 20, "max_queue_ms": 4000, "test_fake": mode})
		report[mode + "_runs"] = runs(await follow(session, 1.3))
		d.microphone_capture_stop()

	var bad := await start({"block_ms": 20, "test_fake": "badformat"})
	report["badformat_runs"] = runs(await follow(bad, 1.0))
	report["badformat_after"] = d.microphone_capture_state()

	var stale := await start({"block_ms": 20, "test_fake": "stale"})
	d.microphone_capture_stop()
	var after_stale := await start({"block_ms": 20, "max_queue_ms": 4000, "test_fake": "steady"})
	await create_timer(0.8).timeout
	report["stale_runs"] = runs(d.microphone_capture_drain(after_stale)["items"])
	d.microphone_capture_stop()

	# async: the main thread does not wait for an open of 400 ms.
	var before := Time.get_ticks_usec()
	var slow := int(d.microphone_capture_start({"block_ms": 20, "test_fake": "steady", "test_open_delay_ms": 400}).get("session", 0))
	var call_usec := Time.get_ticks_usec() - before
	var state_while_opening: Dictionary = d.microphone_capture_state()
	var stop_before := Time.get_ticks_usec()
	var after_slow_stop := await stopped()
	report["async_stop_during_start"] = {
		"start_call_ms": call_usec / 1000.0, "stop_call_ms": (Time.get_ticks_usec() - stop_before) / 1000.0,
		"starting": state_while_opening.get("starting", false), "answer": await answered(slow),
		"answers": answers.get(slow, []).size(), "after": after_slow_stop,
		"items": d.microphone_capture_drain(slow)["items"].size(),
	}
	await create_timer(0.6).timeout # the open finished meanwhile
	report["async_stop_during_start"]["sources_later"] = d.microphone_capture_state().get("test_sources_running", -1)
	report["async_stop_during_start"]["state_later"] = d.microphone_capture_state()

	var first := int(d.microphone_capture_start({"block_ms": 20, "test_fake": "steady", "test_open_delay_ms": 400}).get("session", 0))
	var second := int(d.microphone_capture_start({"block_ms": 20, "test_fake": "steady"}).get("session", 0))
	var first_answer := await answered(first)
	var second_answer := await answered(second)
	await follow(second, 0.5)
	var double_state: Dictionary = d.microphone_capture_state()
	report["async_double_start"] = {
		"first": first_answer, "second": second_answer, "answers": [answers.get(first, []).size(), answers.get(second, []).size()],
		"sources": double_state.get("test_sources_running", -1), "session": double_state.get("session", 0), "second_session": second,
		"blocks": followed.size(), "after": await stopped(),
	}
	report["async_double_start"]["sources_after_stop"] = d.microphone_capture_state().get("test_sources_running", -1)

	# What the add-on adds to a start: from the call to the first block with
	# a source that opens at once (a real engine's open comes on top).
	var quick_begin := Time.get_ticks_usec()
	var quick := int(d.microphone_capture_start({"block_ms": 20, "test_fake": "steady"}).get("session", 0))
	var quick_ms := -1.0
	var polled := 0
	while quick_ms < 0 and polled < 200:
		await create_timer(0.005).timeout
		polled += 1
		for item in d.microphone_capture_drain(quick)["items"]:
			if item["kind"] == "block" and quick_ms < 0:
				quick_ms = (Time.get_ticks_usec() - quick_begin) / 1000.0
	report["first_block_without_engine_ms"] = quick_ms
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
    if (CAPTURE_ONLY) {
      const capture = runCaptureSmoke(executable, project)
      return { version, report: { capture: capture.report }, failures: capture.failures.map((failure) => `capture: ${failure}`) }
    }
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
    if (report.tray_template_headless?.ok !== false || report.tray_template_headless?.error !== 'unsupported') {
      failures.push(`tray_template_headless: ${JSON.stringify(report.tray_template_headless)}`)
    }
    if (report.has_window_minimized_signal !== true) {
      failures.push('window_minimized_changed signal missing on VueGodotDesktop')
    }
    if (process.platform === 'darwin') {
      if (typeof report.screen_capture_status?.supported !== 'boolean') failures.push(`screen_capture_status: ${JSON.stringify(report.screen_capture_status)}`)
      if (typeof report.screen_state?.locked !== 'boolean' || typeof report.screen_state?.displays_asleep !== 'boolean') failures.push(`screen state: ${JSON.stringify(report.screen_state)}`)
      if (report.microphone_capture_refused?.error !== 'not-granted') failures.push(`microphone capture start without permission: ${JSON.stringify(report.microphone_capture_refused)}`)
      if (report.microphone_capture_state?.running !== false) failures.push('microphone capture running after a refusal or the list')
      if (!report.features?.includes('microphone-list') || report.microphones_wrong !== 0 || report.microphone_list_again !== true) {
        failures.push(`microphone list: ${report.microphone_count} entries, ${report.microphones_wrong} wrong, the same again: ${report.microphone_list_again}`)
      }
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
  const keys = (runs) => JSON.stringify((runs ?? []).map((entry) => entry.key))
  const near = (value, expected) => Math.abs(value - expected) < 0.01
  const level = 0.177 // a sine of amplitude 0.25
  // burst: deterministic counts (the source stops after 600 ms of audio).
  const burst = report.burst_drain
  if (report.burst_start?.ok !== true || report.burst_start?.queue_blocks !== 5 || report.burst_answer?.ok !== true) {
    failures.push(`burst start: ${JSON.stringify({ start: report.burst_start, answer: report.burst_answer })}`)
  }
  if (report.burst_running?.app_nap_suppressed !== true || report.burst_running?.listening_default_device !== true) {
    failures.push(`while running: ${JSON.stringify(report.burst_running)}`)
  }
  if (burst?.items !== 5 || burst?.dropped !== 25 || JSON.stringify(burst?.gaps) !== '[25,0,0,0,0]') failures.push(`burst: ${JSON.stringify(burst)}`)
  if (report.burst_ready !== 1) failures.push(`${report.burst_ready} wake-ups while not read, expected 1`)
  if (!burst?.sizes?.every((size) => size === 960) || !burst?.levels?.every((value) => near(value, level))) failures.push(`burst blocks: ${JSON.stringify(burst)}`)
  // follow: woken after every read; no late wake-up of the stopped session.
  const follow = report.follow
  if (!(follow?.drains >= 3) || !(follow?.blocks >= 5)) failures.push(`reading on the wake-up stalled: ${JSON.stringify(follow)}`)
  if (follow?.late_ready_of_old !== 0) failures.push(`a stopped session's late wake-up reached the app: ${JSON.stringify(follow)}`)
  // change: order, both devices' levels (4-channel float, 16-bit interleaved stereo).
  if (keys(report.change_runs) !== JSON.stringify(['block 48000 960', 'device-changed 16000 320', 'block 16000 320', 'device-lost 0 0'])) {
    failures.push(`change order: ${JSON.stringify(report.change_runs)}`)
  } else if (!near(report.change_runs[0].rms, level) || !near(report.change_runs[2].rms, level)) {
    failures.push(`change levels: ${JSON.stringify(report.change_runs)}`)
  }
  const replaced = JSON.stringify(['block 48000 960', 'device-changed 16000 320', 'block 16000 320'])
  if (keys(report.restale_runs) !== replaced) failures.push(`a late notification of the replaced device restarted the new one: ${JSON.stringify(report.restale_runs)}`)
  if (keys(report.lateformat_runs) !== replaced) failures.push(`a late bad buffer of the replaced device ended the new one: ${JSON.stringify(report.lateformat_runs)}`)
  if (keys(report.badformat_runs) !== JSON.stringify(['error 0 0']) || report.badformat_runs?.[0]?.error !== 'unsupported-format') {
    failures.push(`unreadable buffers: ${JSON.stringify(report.badformat_runs)}`)
  }
  // The stopped state at once (no device values), the resources within 1 s.
  const stoppedAtOnce = (state) => state?.running === false && state?.device === '' && state?.sample_rate === 0 && state?.channels === 0 && state?.voice_processing === false
  const released = (state) => state?.running === false && state?.listening_default_device === false && state?.app_nap_suppressed === false
  for (const [label, after] of [
    ['after stop', report.burst_after_stop],
    ['after a stop during a start', report.async_stop_during_start?.after],
    ['after the double start', report.async_double_start?.after],
  ]) {
    if (!stoppedAtOnce(after?.at_once)) failures.push(`${label}, at once: ${JSON.stringify(after?.at_once)}`)
    if (!released(after?.later)) failures.push(`${label}, later: ${JSON.stringify(after?.later)}`)
  }
  for (const [label, state] of [
    ['after device-lost', report.change_after],
    ['after unsupported-format', report.badformat_after],
  ]) {
    if (!stoppedAtOnce(state) || !released(state)) failures.push(`${label}: ${JSON.stringify(state)}`)
  }
  // The main thread does not wait for the engine; a stop during the open closes it.
  const slow = report.async_stop_during_start
  if (!(slow?.start_call_ms < 50) || !(slow?.stop_call_ms < 50)) failures.push(`the main thread waited for the engine: ${JSON.stringify(slow)}`)
  if (slow?.starting !== true) failures.push(`no "starting" state while the device opens: ${JSON.stringify(slow)}`)
  if (slow?.answer?.ok !== false || slow?.answer?.error !== 'stopped' || slow?.answers !== 1 || slow?.items !== 0) {
    failures.push(`a stop during a start: ${JSON.stringify(slow)}`)
  }
  if (slow?.sources_later !== 0 || !released(slow?.state_later)) failures.push(`the device stayed open after a stop during its start: ${JSON.stringify(slow)}`)
  const double = report.async_double_start
  if (double?.first?.error !== 'stopped' || double?.second?.ok !== true || JSON.stringify(double?.answers) !== '[1,1]') {
    failures.push(`a second start during a start: ${JSON.stringify(double)}`)
  }
  if (!(report.first_block_without_engine_ms > 0 && report.first_block_without_engine_ms < 200)) {
    failures.push(`first block without an engine after ${report.first_block_without_engine_ms} ms`)
  }
  if (double?.sources !== 1 || double?.session !== double?.second_session || !(double?.blocks >= 5) || double?.sources_after_stop !== 0) {
    failures.push(`not one capture after a second start during a start: ${JSON.stringify(double)}`)
  }
  if (keys(report.stale_runs) !== JSON.stringify(['block 48000 960'])) failures.push(`stale notification changed the next session: ${JSON.stringify(report.stale_runs)}`)
  return { report, failures }
}

// --capture-only: only the microphone capture end to end (a quick run while
// working on the capture).
const CAPTURE_ONLY = process.argv.includes('--capture-only')

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { version, report, failures } = runNativeSmoke()
    if (CAPTURE_ONLY) {
      console.log(JSON.stringify({ godot: version, ...report, failures }, null, 2))
      if (failures.length > 0) {
        console.error(`[smoke-native] failed: ${failures.join('; ')}`)
        process.exit(1)
      }
      console.log('[smoke-native] capture ok')
      process.exit(0)
    }
    const packed = runPackedPackageSmoke(requireGodotExecutable().executable)
    if (!packed.singleton) failures.push('packed package: singleton missing')
    if (packed.doubleLoad) failures.push('packed package: Godot loaded the extension twice')
    if (packed.extensionsListed.length !== 1) failures.push(`packed package: extensions ${packed.extensionsListed.join(', ')}`)
    // Non-activating windows and the launch guard on real AppKit (no window is shown).
    const godotAppKit = process.platform === 'darwin' ? runGodotAppKitCheck() : { ok: true, skipped: true }
    if (!godotAppKit.ok) failures.push(`godot appkit: ${godotAppKit.failures.join('; ')}`)
    // Non-activating NSPanel input and Space-safe focus restore on real AppKit (no window is shown).
    const inputPanel = process.platform === 'darwin' ? runInputPanelCheck() : { ok: true, skipped: true }
    if (!inputPanel.ok) failures.push(`input panel: ${inputPanel.failures.join('; ')}`)
    // Status-bar template image sizing and toggle on real AppKit (no window or status item is shown).
    const trayIcon = process.platform === 'darwin' ? runTrayIconCheck() : { ok: true, skipped: true }
    if (!trayIcon.ok) failures.push(`tray icon: ${trayIcon.failures.join('; ')}`)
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
    // Waiting events come before the next frame: the real run loop and event queue of AppKit, frames as Godot runs them.
    const earlyInput = process.platform === 'darwin' ? runEarlyInputCheck() : { ok: true, skipped: true }
    if (!earlyInput.ok) failures.push(`early input: ${earlyInput.failures.join('; ')}`)
    // Capture image steps on synthetic pictures: size, brightness grid, change, encoding and their cost.
    const captureImage = process.platform === 'darwin' ? runCaptureImageCheck() : { ok: true, skipped: true }
    if (!captureImage.ok) failures.push(`capture image: ${captureImage.failures.join('; ')}`)
    const windowsPicture = process.platform === 'win32' ? { ok: true, skipped: true } : runWindowsPictureCheck()
    if (!windowsPicture.ok) failures.push(`windows picture: ${windowsPicture.failures.join('; ')}`)
    // Microphone blocks and levels from a fake source.
    const audioBlocks = process.platform === 'darwin' ? runAudioBlocksCheck() : { ok: true, skipped: true }
    if (!audioBlocks.ok) failures.push(`audio blocks: ${audioBlocks.failures.join('; ')}`)
    // The capture's queue between the tap thread and the main thread, also under ThreadSanitizer.
    const micStream = process.platform === 'darwin' ? runMicStreamCheck() : { ok: true, skipped: true }
    if (!micStream.ok) failures.push(`mic stream: ${micStream.failures.join('; ')}`)
    console.log(
      JSON.stringify(
        { godot: version, ...report, packedPackageInsideProject: packed, godotAppKit, inputPanel, trayIcon, spacePlacement, earlyInput, captureImage, windowsPicture, audioBlocks, micStream },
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
