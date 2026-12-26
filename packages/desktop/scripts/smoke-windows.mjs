// Stock-Godot smoke of the vuegodot_desktop add-on on Windows x64.
//
//   node scripts/smoke-windows.mjs [--window]
//
// Without an option: headless, the calls that need no window. No microphone or
// screen is opened and no Run entry is written. --window also opens a window,
// hides and shows it, presses Ctrl+Alt+F9 and moves the mouse.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installAddon, packageRoot, requireGodotExecutable } from './lib/godot.mjs'

const headlessChecks = `
	check("platform", d.get_platform() == "windows")
	check("features", Array(d.get_supported_features()).has("global-hotkey"))
	check("login item only in an exported app", d.login_item_status().error == "not-exported")
	check("login item is not written", d.login_item_set(true, "vuegodot-smoke").error == "not-exported")
	check("unknown key", d.hotkey_register("Nope", 2).error == "unknown-key")
	check("no window", not d.order_out_window(0) and not d.set_window_click_region(0, true, PackedVector2Array()))
	check("microphone status", d.microphone_status() in ["granted", "denied"])
	check("microphones", d.microphone_devices().all(func(one): return one.id.length() == 64 and not one.name.is_empty()))
	check("microphone closed", not d.microphone_capture_state().running)
	check("screen state", d.get_screen_state().ok)
	check("no screen selection", not d.screen_capture_status().granted and not d.screen_capture_pick(0))
	d.screen_capture_result.connect(func(id, result): capture = [id, result])
	var request: int = d.screen_capture_async({})
	await wait_for(func(): return capture.size() == 2)
	check("a capture without a selection is refused", capture.size() == 2 and capture[0] == request and capture[1].error in ["not-granted", "screen-unavailable"])
	check("macOS calls are unsupported", d.begin_keyboard_input(0).error == "unsupported")
	var key: Dictionary = d.hotkey_register("F9", 6)
	check("hotkey", key.ok and d.hotkey_count() == 1)
	check("hotkey in use", d.hotkey_register("F9", 6).error == "in-use")
	check("hotkey released", d.hotkey_unregister(key.id) and d.hotkey_count() == 0)
`

// Each group runs in its own program, so a failure or a crash at the exit has
// one possible cause.
const openWindow = `
	root.borderless = true
	root.position = Vector2i(100, 100)
	root.size = Vector2i(400, 300)
	await create_timer(1.0).timeout
	var handle := DisplayServer.window_get_native_handle(DisplayServer.WINDOW_HANDLE)
	check("window has a handle", handle != 0)
`
const showChecks = `${openWindow}
	check("window shows", d.is_window_on_screen(handle))
	check("window hides", d.order_out_window(handle) and not d.is_window_on_screen(handle))
	await create_timer(0.3).timeout
	check("window shows again", d.order_front_window(handle, true) and d.is_window_on_screen(handle))
	await create_timer(0.3).timeout
	check("window keeps its size", root.size == Vector2i(400, 300))
`
const inputChecks = `${openWindow}
	var events := []
	var on_hotkey := func(id, pressed): events.append([id, pressed])
	d.global_hotkey.connect(on_hotkey)
	var held: int = d.hotkey_register("F9", 6).id
	var area := PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 100), Vector2(0, 100)])
	check("click region", d.set_window_click_region(handle, true, area))
	var out := OS.get_environment("VGD_SMOKE_INPUT_OUT")
	OS.create_process("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", OS.get_environment("VGD_SMOKE_INPUT"),
		"-Window", str(handle), "-InsideX", "150", "-InsideY", "150", "-OutsideX", "400", "-OutsideY", "300", "-Out", out])
	await wait_for(func(): return FileAccess.file_exists(out), 30.0)
	check("hotkey press and release: " + str(events), events == [[held, true], [held, false]])
	var input := FileAccess.get_file_as_string(out).strip_edges()
	check("click region follows the mouse: " + input, input == "inside=False outside=True")
	check("window still shows", d.is_window_on_screen(handle))
	# The hotkey stays for the shutdown to release. The lambda must not: the
	# singleton lives longer than GDScript, and Godot crashes when it frees a
	# lambda with captures after that (on macOS too).
	d.global_hotkey.disconnect(on_hotkey)
	check("click region off", d.set_window_click_region(handle, false, PackedVector2Array()))
`

const script = (checks, addon) => `extends SceneTree

var d: Object
var capture := []
var failures := []

func check(name: String, ok: bool) -> void:
	print(("ok " if ok else "FAILED ") + name)
	if not ok:
		failures.append(name)

func wait_for(done: Callable, seconds := 5.0) -> void:
	var end := Time.get_ticks_msec() + seconds * 1000
	while not done.call() and Time.get_ticks_msec() < end:
		await process_frame

func _initialize() -> void:
	run.call_deferred()

func run() -> void:
	d = Engine.get_singleton("VueGodotDesktop") if Engine.has_singleton("VueGodotDesktop") else null
	check("add-on: " + str(d != null), (d != null) == ${addon})
	if not failures:
		await checks()
	print("VGD_WINDOWS " + JSON.stringify({ "failures": failures }))
	quit(1 if failures else 0)

func checks() -> void:${checks}`

const windowed = process.argv.includes('--window')
if (process.platform !== 'win32') throw new Error('smoke:windows runs on Windows x64')
const { executable } = requireGodotExecutable()
const WINDOW_ARGS = ['--audio-driver', 'Dummy', '--rendering-method', 'gl_compatibility', '--rendering-driver', 'opengl3_angle']

/** Run the checks in a new project; the exit code, or an error text. */
const run = (name, checks, args, addon = true) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-windows-'))
  try {
    fs.writeFileSync(path.join(dir, 'project.godot'), 'config_version=5\n\n[application]\n\nconfig/name="vgd-windows-smoke"\n')
    fs.mkdirSync(path.join(dir, '.godot'))
    if (addon) {
      installAddon(dir)
      fs.writeFileSync(path.join(dir, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    }
    fs.writeFileSync(path.join(dir, 'smoke.gd'), script(checks, addon))
    const result = spawnSync(executable, [...args, '--path', dir, '--script', 'smoke.gd'], {
      encoding: 'utf-8',
      timeout: 120_000,
      env: {
        ...process.env,
        VGD_SMOKE_INPUT: path.join(packageRoot, 'scripts/windows-input.ps1'),
        VGD_SMOKE_INPUT_OUT: path.join(dir, 'input.txt'),
      },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const passed = output.includes('VGD_WINDOWS {"failures":[]}')
    const exit = result.signal ?? `0x${(result.status >>> 0).toString(16)}`
    console.log(`== ${name}\n${output}\n== ${name}: checks ${passed ? 'pass' : 'FAIL'}, exit ${exit}\n`)
    return { name, passed, exit }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const results = [run('headless', headlessChecks, ['--headless'])]
if (windowed) {
  results.push(
    run('engine without the add-on', openWindow, WINDOW_ARGS, false),
    run('window', openWindow, WINDOW_ARGS),
    run('show and hide', showChecks, WINDOW_ARGS),
    run('hotkey and click region', inputChecks, WINDOW_ARGS),
  )
}
const bad = results.filter((result) => !result.passed || result.exit !== '0x0')
if (bad.length > 0) {
  throw new Error(`Windows smoke failed: ${bad.map(({ name, passed, exit }) => `${name} (checks ${passed ? 'pass' : 'fail'}, exit ${exit})`).join('; ')}`)
}
console.log('[smoke-windows] ok')
