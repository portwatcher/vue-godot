// Input before the frame, in the official Godot with the add-on: keys, a window that closes, one that goes away while it gets
// a key, a new size, menus and dialogs, composed text, code that runs the run loop, and the start and the end of the app, each
// with the events right before a frame, and keys in the pause between two frames. It runs with both settings on, without the end
// of the pause by input, and without both. Everything must be the same, except how long the events wait for their frame.
//
//   GODOT_BIN=... node scripts/check-early-input-godot.mjs
//
// macOS with a screen. The windows show their last pixels in the corner of the screen. No focus and no icon in the Dock.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, packageRoot, repoRoot, requireGodotExecutable } from './lib/godot.mjs'

const script = `extends SceneTree

var report := {"features": [], "failures": [], "late": {}}
var started := {} # process frame: its start, in microseconds
var busy := false # a frame runs script code now
var got: Array = [] # [what, process frame]
var sent := 0
var other: Window
var in_frame := Callable() # runs once, in the next frame
var only_while := "" # or in the next one while this is open

func check(ok: bool, name: String) -> void:
	if not ok:
		report["failures"].append(name)

func note(what: String) -> void:
	check(not busy, what + " in the middle of a frame")
	got.append([what, Engine.get_process_frames()])

func _init() -> void:
	for feature in Engine.get_singleton("VueGodotDesktop").get_supported_features():
		if feature.begins_with("input-"):
			report["features"].append(feature)
	root.close_requested.connect(func() -> void: note("main closes"))
	process_frame.connect(frame)
	root.ready.connect(start)

# An app and its JavaScript start before the first frame.
func start() -> void:
	auto_accept_quit = false # Godot takes it from the project after _init()
	root.title = "main"
	busy = true
	run_loop()
	busy = false
	run.call_deferred()

# Code that runs the run loop, with an event that arrives in it.
func run_loop() -> void:
	OS.set_environment("EARLY_INPUT_EVENTS", "close main")
	OS.set_environment("EARLY_INPUT_RUN_LOOP", "0.03")

# Each frame has some work in it, so an event that comes in the middle would be seen.
func frame() -> void:
	busy = true
	started[Engine.get_process_frames()] = Time.get_ticks_usec()
	OS.delay_usec(500)
	if in_frame.is_valid() and OS.get_environment("EARLY_INPUT_OPEN") == only_while:
		var work := in_frame
		in_frame = Callable()
		work.call()
	busy = false

func send(events: String) -> void:
	got.clear()
	sent = Engine.get_process_frames()
	OS.set_environment("EARLY_INPUT_EVENTS", events)

func expect(name: String, wanted: Array, frames := 12) -> void:
	for i in frames:
		await process_frame
	var names := got.map(func(one: Array) -> String: return one[0])
	check(names == wanted, "%s: %s, not %s" % [name, names, wanted])
	if got.size() > 0:
		report["late"][name] = max(report["late"].get(name, 0), got[0][1] - sent - 1)

func open(title: String) -> Window:
	var window := Window.new()
	window.title = title
	window.size = Vector2i(200, 160)
	window.position = DisplayServer.screen_get_size() - Vector2i(2, 2)
	window.window_input.connect(func(event: InputEvent) -> void:
		if event is InputEventKey and event.pressed:
			note(title + " " + char(event.unicode)))
	window.close_requested.connect(func() -> void: note(title + " closes"))
	root.add_child(window)
	for i in 10:
		await process_frame
	return window

func run() -> void:
	root.window_input.connect(func(event: InputEvent) -> void:
		if event is InputEventKey and event.pressed:
			note("main " + char(event.unicode)))
	sent = Engine.get_process_frames()
	await expect("the start", ["main closes"], 30)
	report["late"].erase("the start") # it came before the first frame

	for menu in ["", "drag", "dialog"]:
		send("uncounted " + menu + " nowhere" if menu != "" else "")
		only_while = menu
		in_frame = run_loop
		# An open menu takes the event itself.
		var name: String = "a run loop in a frame, open: " + menu
		await expect(name, [] if menu != "" else ["main closes"], 60)
		report["late"].erase(name)
		check(not in_frame.is_valid(), name + ": it ran")
	only_while = ""

	for i in 40:
		send("key main a")
		await expect("a key", ["main a"])
	send(";".join(range(26).map(func(i: int) -> String: return "key main " + char(97 + i))))
	await expect("26 keys", range(26).map(func(i: int) -> String: return "main " + char(97 + i)))

	# Keys in the pause between two frames, and the number of frames while they come.
	var gaps: Array = []
	var first := Engine.get_process_frames()
	for i in 40:
		send("pause key main a")
		await expect("a key in the pause", ["main a"])
		gaps.append((started[got[0][1]] - started[sent]) / 1000.0)
	var last := Engine.get_process_frames()
	gaps.sort()
	report["ms_to_the_frame_of_a_key_in_the_pause"] = gaps[20]
	report["ms_for_a_frame"] = (started[last] - started[first]) / 1000.0 / (last - first)
	report["late"].erase("a key in the pause")

	# A frame that asks for the events itself.
	send("key main p")
	await process_frame
	DisplayServer.process_events()
	await expect("keys and process_events()", ["main p"])

	# Another title for each: AppKit keeps a closed window in its list for a while.
	other = await open("first")
	send("key first a;close first;key first b;key main c")
	await expect("a window that asks to close", ["first closes", "first a", "first b", "main c"])

	# The window goes away inside its own callback, with a key before and a key after that are still on their way.
	other.close_requested.connect(func() -> void: other.hide())
	send("key first a;close first;key first b;key main c")
	await expect("a window that hides when it closes", ["first closes", "main c"])
	other.queue_free()
	other = await open("second")
	other.window_input.connect(func(event: InputEvent) -> void:
		if event is InputEventKey and event.pressed:
			other.queue_free())
	send("key second a;key second b;key main c")
	await expect("a window that is freed by its key", ["second a", "second b", "main c"])
	check(not is_instance_valid(other), "the window is freed")

	other = await open("third")
	var size := other.size
	other.size_changed.connect(func() -> void: note("size"))
	send("resize third 40;key third a")
	await expect("a new size", ["size", "third a"])
	check(other.size.x == size.x + int(40 * DisplayServer.screen_get_scale()), "the window has the new size: %s after %s" % [other.size, size])
	for mode in ["drag", "dialog"]:
		send(mode + " third")
		await expect(mode, range(12).map(func(_i: int) -> String: return "size"), 60)
		var frames := {}
		for one in got:
			frames[one[1]] = true
		report["late"].erase(mode) # its first new size comes later
		check(frames.size() >= 5, "%s: %d frames in it" % [mode, frames.size()])
		send("key third a")
		await expect("a key after the " + mode, ["third a"])

	var field := LineEdit.new()
	field.size = Vector2(150, 30)
	other.add_child(field)
	field.grab_focus()
	DisplayServer.window_set_ime_active(true, other.get_window_id())
	await process_frame
	var changes: Array = []
	field.text_changed.connect(func(text: String) -> void: changes.append(text))
	var steps := ["compose third に", "compose third にほ", "compose third 日本", "commit third 日本", "compose third ご", "commit third 語"]
	send(";".join(steps))
	for i in 12:
		await process_frame
	check(field.text == "日本語" and changes == ["日本語"], "text composed at once: %s after %s" % [field.text, changes])
	field.text = ""
	changes.clear()
	for step in steps:
		send(step)
		for i in 10:
			await process_frame
	check(field.text == "日本語" and changes == ["日本", "日本語"], "text composed in steps: %s after %s" % [field.text, changes])
	other.queue_free()
	await process_frame

	send("key main y;quit;key main z")
	await expect("the end of the app", ["main closes", "main y", "main z"])
	report["frames"] = Engine.get_process_frames()
	print("EARLY_INPUT_GODOT " + JSON.stringify(report))
	quit()
`

const { executable, version } = requireGodotExecutable()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-early-input-'))
try {
  const library = path.join(dir, 'events.dylib')
  execFileSync(
    'clang',
    [
      ...['-O2', '-fobjc-arc', '-dynamiclib', '-framework', 'AppKit', '-framework', 'Carbon', '-o', library],
      path.join(repoRoot, 'test/fixtures/webview-race/godot/quiet.m'),
      path.join(packageRoot, 'native/tests/early_input_events.m'),
    ],
    { stdio: 'inherit' },
  )
  const corner = execFileSync(
    'osascript',
    [
      ...['-l', 'JavaScript', '-e'],
      "ObjC.import('AppKit'); const s = $.NSScreen.mainScreen, r = s.backingScaleFactor; (s.frame.size.width * r - 2) + ',' + (s.frame.size.height * r - 2)",
    ],
    { encoding: 'utf-8' },
  ).trim()
  const settings = { both: '', 'before the frame': 'macos/input_ends_pause=false\n', none: 'macos/input_before_frame=false\n' }
  const reports = Object.entries(settings).map(([name, setting]) => {
    const on = name !== 'none'
    const project = path.join(dir, name)
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(
      path.join(project, 'project.godot'),
      `config_version=5

[application]
config/name="EarlyInput"
run/low_processor_mode=true

[display]
window/subwindows/embed_subwindows=false

[rendering]
renderer/rendering_method="gl_compatibility"

[vue_godot_desktop]
macos/activation_policy="accessory"
${setting}`,
    )
    fs.writeFileSync(path.join(project, 'check.gd'), script)
    installAddon(project)
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    const run = spawnSync(
      executable,
      godotCommandArguments(['--audio-driver', 'Dummy', '--path', project, '--position', corner, '--script', 'res://check.gd']),
      { encoding: 'utf-8', timeout: 90_000, env: { ...process.env, DYLD_INSERT_LIBRARIES: library } },
    )
    const output = `${run.stdout}${run.stderr}`
    const line = output.split('\n').find((entry) => entry.startsWith('EARLY_INPUT_GODOT '))
    if (!line) return { failures: [`no report, status ${run.status}, signal ${run.signal}: ${output.slice(-3000)}`] }
    const report = JSON.parse(line.slice(line.indexOf('{')))
    const features = { both: 'input-before-frame,input-ends-pause', 'before the frame': 'input-before-frame', none: '' }[name]
    if (String(report.features) !== features) report.failures.push(`the features are ${report.features}`)
    // The low processor mode has a frame each 6.9 ms, and the key comes after 3 ms.
    if (name === 'both' ? report.ms_to_the_frame_of_a_key_in_the_pause > 6.5 : report.ms_to_the_frame_of_a_key_in_the_pause < 6.5) {
      report.failures.push(`a key in the pause has its frame after ${report.ms_to_the_frame_of_a_key_in_the_pause} ms`)
    }
    if (report.ms_for_a_frame < 6.8) report.failures.push(`a frame each ${report.ms_for_a_frame} ms`)
    if (run.status !== 0) report.failures.push(`status ${run.status}, signal ${run.signal}`)
    report.failures.push(...output.split('\n').filter((entry) => /^(SCRIPT |USER )?ERROR/.test(entry)))
    for (const [name, late] of Object.entries(report.late)) {
      // process_events() takes them in its frame.
      if (on || name.includes('process_events') ? late > 0 : late < 1) report.failures.push(`${name}: ${late} frames late`)
    }
    return { settings: name, ...report }
  })
  console.log(JSON.stringify({ godot: version, reports }, null, 2))
  const ok = reports.every((report) => report.failures.length === 0)
  console.log(ok ? '[check-early-input-godot] ok' : '[check-early-input-godot] failed')
  process.exitCode = ok ? 0 : 1
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
