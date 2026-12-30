// Runs checks in GDScript against the add-on, each group in a new project and a program of its own: a failure or a crash
// at the exit then has one possible cause.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installAddon, requireGodotExecutable } from './godot.mjs'

/** The start of checks that need a window of 400 x 300 at 100, 100. */
export const openWindow = `
	root.borderless = true
	root.position = Vector2i(100, 100)
	root.size = Vector2i(400, 300)
	await create_timer(1.0).timeout
	var handle := DisplayServer.window_get_native_handle(DisplayServer.WINDOW_HANDLE)
	check("window has a handle", handle != 0)
`
export const showChecks = `${openWindow}
	check("window shows", d.is_window_on_screen(handle))
	check("window hides", d.order_out_window(handle) and not d.is_window_on_screen(handle))
	await create_timer(0.3).timeout
	check("window shows again", d.order_front_window(handle, true))
	await create_timer(0.3).timeout
	check("window is on the screen", d.is_window_on_screen(handle))
	check("window keeps its place and size: " + str(root.position), root.position == Vector2i(100, 100) and root.size == Vector2i(400, 300))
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
	print("VGD_SMOKE " + JSON.stringify({ "failures": failures }))
	quit(1 if failures else 0)

func checks() -> void:${checks}`

/**
 * Runs the checks with these arguments of Godot. `env` gets the folder of the project.
 * @returns the name, whether all checks passed, and the exit code, or a signal
 */
export function runChecks(name, checks, args, { addon = true, env = () => ({}) } = {}) {
  const { executable } = requireGodotExecutable()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-smoke-'))
  try {
    fs.writeFileSync(path.join(dir, 'project.godot'), 'config_version=5\n\n[application]\n\nconfig/name="vgd-smoke"\n')
    fs.mkdirSync(path.join(dir, '.godot'))
    if (addon) {
      installAddon(dir)
      fs.writeFileSync(path.join(dir, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    }
    fs.writeFileSync(path.join(dir, 'smoke.gd'), script(checks, addon))
    const result = spawnSync(executable, [...args, '--path', dir, '--script', 'smoke.gd'], {
      encoding: 'utf-8',
      timeout: 120_000,
      env: { ...process.env, ...env(dir) },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const passed = output.includes('VGD_SMOKE {"failures":[]}')
    const exit = result.signal ?? `0x${(result.status >>> 0).toString(16)}`
    console.log(`== ${name}\n${output}\n== ${name}: checks ${passed ? 'pass' : 'FAIL'}, exit ${exit}\n`)
    return { name, passed, exit }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function requirePassed(results) {
  const bad = results.filter((result) => !result.passed || result.exit !== '0x0')
  if (bad.length > 0) {
    throw new Error(`Smoke failed: ${bad.map(({ name, passed, exit }) => `${name} (checks ${passed ? 'pass' : 'fail'}, exit ${exit})`).join('; ')}`)
  }
}
