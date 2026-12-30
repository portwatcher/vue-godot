// Stock-Godot smoke of the vuegodot_desktop add-on on Linux x86_64.
//
//   node scripts/smoke-linux.mjs [--window] [--sound]
//
// Without an option: headless, the calls that need no window. `--window` needs an X server and `xdotool`; it opens a window,
// hides and shows it, presses Ctrl+Alt+K and the mouse. `--sound` needs a PulseAudio server and `pactl`: it plays a tone into a
// virtual microphone, records it and removes the microphone again. In CI all of it runs in a session of its own:
//
//   dbus-run-session -- xvfb-run -a npm run smoke:linux --workspace=packages/desktop -- --window --sound
import { execFileSync } from 'node:child_process'
import { openWindow, requirePassed, runChecks, showChecks } from './lib/smoke.mjs'

const headlessChecks = `
	check("platform", d.get_platform() == "linux")
	check("no hotkeys without an X server", not Array(d.get_supported_features()).has("global-hotkey") and d.hotkey_register("K", 6).error == "unsupported")
	check("no window", not d.order_out_window(0) and not d.is_window_on_screen(0))
	check("microphone status", d.microphone_status() in ["granted", "unknown"])
	check("microphones", d.microphone_devices().all(func(one): return one.id.length() == 64 and not one.name.is_empty()))
	check("microphone closed", not d.microphone_capture_state().running and not d.microphone_capture_stop())
	var state: Dictionary = d.get_screen_state()
	check("screen state", state.ok == Array(d.get_supported_features()).has("screen-state") and not state.locked)
	check("no screen capture", not d.screen_capture_status().supported)
	check("macOS calls are unsupported", d.begin_keyboard_input(0).error == "unsupported")
`

const inputChecks = `${openWindow}
	check("features", ["real-hide", "global-hotkey", "pointer-outside-press"].all(func(one): return Array(d.get_supported_features()).has(one)))
	var events := []
	var on_hotkey := func(id, pressed): events.append([id, pressed])
	d.global_hotkey.connect(on_hotkey)
	check("unknown key", d.hotkey_register("Nope", 2).error == "unknown-key")
	check("keys of the server", d.hotkey_check("F9", 6).error == "system-shortcut" and d.hotkey_check("F9", 2).ok)
	var held: int = d.hotkey_register("K", 6).id
	check("hotkey in use", d.hotkey_register("K", 6).error == "in-use" and d.hotkey_count() == 1)
	OS.execute("xdotool", ["keydown", "ctrl", "keydown", "alt", "keydown", "k"])
	await wait_for(func(): return events.size() == 1)
	# Longer than the server waits before it repeats a key.
	await create_timer(0.8).timeout
	check("hotkey press, once: " + str(events), events == [[held, true]])
	OS.execute("xdotool", ["keyup", "ctrl", "keyup", "alt", "keyup", "k"])
	await wait_for(func(): return events.size() == 2)
	check("hotkey release: " + str(events), events == [[held, true], [held, false]])
	OS.execute("xdotool", ["key", "k"])
	await create_timer(0.3).timeout
	check("other modifiers are another key", events.size() == 2)
	OS.execute("xdotool", ["mousemove", "150", "150", "mousedown", "1"])
	check("a press in the window is not outside", not d.is_pointer_pressed_outside_app())
	OS.execute("xdotool", ["mouseup", "1", "mousemove", "600", "500"])
	check("no press", not d.is_pointer_pressed_outside_app())
	OS.execute("xdotool", ["mousedown", "1"])
	check("a press outside", d.is_pointer_pressed_outside_app())
	OS.execute("xdotool", ["mouseup", "1"])
	# See smoke-windows.mjs: the singleton lives longer than GDScript.
	d.global_hotkey.disconnect(on_hotkey)
`

/** With a virtual microphone that hears a tone of 440 Hz with an amplitude of a half, or with none. */
const soundChecks = `
	var started := []
	var on_start := func(session, result): started.append([session, result])
	d.microphone_capture_started.connect(on_start)
	var names: Array = d.microphone_devices().map(func(one): return one.name)
	check("microphone is listed first: " + str(names), names.size() > 0 and names[0] == "SmokeMic")
	var first: Dictionary = d.microphone_capture_start({"block_ms": 20.0})
	await wait_for(func(): return started.size() == 1)
	check("microphone opens: " + str(started), started.size() == 1 and started[0][0] == first.session and started[0][1].ok and started[0][1].device == "SmokeMic")
	# The virtual microphone needs about two seconds for its first sound.
	var ready := []
	var on_ready := func(session): ready.append(session)
	d.microphone_capture_ready.connect(on_ready)
	await wait_for(func(): return ready.size() > 0)
	await create_timer(0.3).timeout
	d.microphone_capture_drain(first.session)
	await create_timer(0.6).timeout
	d.microphone_capture_ready.disconnect(on_ready)
	var got: Dictionary = d.microphone_capture_drain(first.session)
	var blocks: Array = got.items.filter(func(one): return one.kind == "block")
	check("blocks of 20 ms: %d" % blocks.size(), blocks.size() > 15 and blocks.size() < 45 and blocks.all(func(one): return one.frame_count == 320 and one.sample_rate == 16000.0))
	var last: Dictionary = blocks[-1]
	check("the tone: rms %.3f, peak %.3f" % [last.rms, last.peak], absf(last.rms - 0.354) < 0.03 and absf(last.peak - 0.5) < 0.05)
	var crossings := 0
	for block: Dictionary in blocks.slice(-10):
		for i in range(1, block.frames.size()):
			crossings += int(block.frames[i - 1].x < 0.0 and block.frames[i].x >= 0.0)
	check("440 Hz: %d in 200 ms" % crossings, absi(crossings - 88) <= 10)
	check("microphone stops", d.microphone_capture_stop() and not d.microphone_capture_state().running)
	var second: Dictionary = d.microphone_capture_start({})
	d.microphone_capture_stop()
	await wait_for(func(): return started.size() == 2)
	check("a stop while it opens", started[-1][0] == second.session and started[-1][1].error == "stopped")
	OS.execute("pactl", ["set-default-source", "smoke.monitor"])
	d.microphone_capture_start({})
	await wait_for(func(): return started.size() == 3)
	check("the sound of the loudspeaker is no microphone: " + str(started[-1][1]), started[-1][1].error == "no-device")
	OS.execute("pactl", ["set-default-source", "smoke_mic"])
	var third: Dictionary = d.microphone_capture_start({})
	await wait_for(func(): return started.size() == 4)
	OS.execute("pactl", ["exit"])
	await create_timer(1.0).timeout
	var after: Dictionary = d.microphone_capture_drain(third.session)
	check("the server goes away", not after.running and after.items[-1].get("event", "") == "device-lost")
	d.microphone_capture_started.disconnect(on_start)
`

if (process.platform !== 'linux') throw new Error('smoke:linux runs on Linux x86_64')
const WINDOW_ARGS = ['--display-driver', 'x11', '--audio-driver', 'Dummy', '--rendering-method', 'gl_compatibility']
const results = [runChecks('headless', headlessChecks, ['--headless'])]
if (process.argv.includes('--window')) {
  results.push(runChecks('show and hide', showChecks, WINDOW_ARGS), runChecks('hotkey and mouse', inputChecks, WINDOW_ARGS))
}
if (process.argv.includes('--sound')) {
  const pactl = (...args) => execFileSync('pactl', args, { encoding: 'utf8' })
  pactl('load-module', 'module-null-sink', 'sink_name=smoke')
  pactl('load-module', 'module-remap-source', 'master=smoke.monitor', 'source_name=smoke_mic', 'source_properties=device.description=SmokeMic')
  pactl('load-module', 'module-sine', 'sink=smoke', 'frequency=440')
  pactl('set-default-source', 'smoke_mic')
  results.push(runChecks('microphone', soundChecks, ['--headless']))
}
requirePassed(results)
console.log('[smoke-linux] ok')
