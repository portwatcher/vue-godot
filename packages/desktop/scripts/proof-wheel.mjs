// Screen proof of the wheel on a click-through companion window, with real
// (synthetic HID) wheel input, and of the anchored resize.
//
// A Godot app with the add-on, launched in the background (accessory, not
// active): a "below" window and over it a borderless transparent "pet"
// window whose hit region is its top half. The helper scrolls inside the
// region (lines, then a phased pixel gesture) and outside it (lines), over
// the app's own windows only, after checking the lock, held modifiers, that
// the app is not active and that the window under the point is the app's.
// Then the app resizes the pet around its bottom centre in one call and the
// window list shows whether the bottom stayed.
//
//   node scripts/proof-wheel.mjs --slot
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, requireGodotExecutable } from './lib/godot.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const script = `extends SceneTree

var d
var pet: Window

func _log(kind: String, data: Dictionary) -> void:
	data["t"] = Time.get_unix_time_from_system()
	print("VGD_WHEEL " + kind + " " + JSON.stringify(data))

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	_run()

func _wheel_info(event) -> Dictionary:
	if event is InputEventMouseButton and event.pressed and event.button_index >= 4 and event.button_index <= 7:
		return {"kind": "button", "index": event.button_index, "factor": event.factor, "x": event.position.x, "y": event.position.y}
	if event is InputEventPanGesture:
		return {"kind": "pan", "dy": event.delta.y, "x": event.position.x, "y": event.position.y}
	return {}

var seen := {}

func _count(window: String, event) -> void:
	var key: String = window + ":" + str(event.get_class())
	seen[key] = int(seen.get(key, 0)) + 1

func _on_below(event) -> void:
	_count("below", event)
	var info := _wheel_info(event)
	if info.size() > 0:
		_log("below", info)

func _on_pet(event) -> void:
	_count("pet", event)
	var info := _wheel_info(event)
	if info.size() > 0:
		_log("pet-godot", info)

func _run() -> void:
	# As installDesktop() does: end the background launch (prohibited policy)
	# now, not after 5 s; a prohibited app gets no events.
	d.finish_launch()
	var root: Window = get_root()
	root.title = "vue-godot wheel proof"
	root.window_input.connect(_on_below)
	pet = Window.new()
	pet.borderless = true
	pet.transparent = true
	pet.transparent_bg = true
	pet.always_on_top = true
	pet.unfocusable = true
	pet.size = Vector2i(400, 600)
	pet.position = Vector2i(0, 0)
	root.add_child(pet)
	var body := ColorRect.new()
	body.color = Color(0.2, 0.5, 0.9, 0.8)
	body.size = Vector2(400, 300)
	pet.add_child(body)
	# The hit region: the top half of the pet window (window pixels).
	pet.mouse_passthrough_polygon = PackedVector2Array([Vector2(0, 0), Vector2(400, 0), Vector2(400, 300), Vector2(0, 300)])
	pet.window_input.connect(_on_pet)
	pet.show()
	await process_frame
	await process_frame
	# Over the middle of the below window, wherever Godot put it.
	var below_position := DisplayServer.window_get_position(0)
	var below_size := DisplayServer.window_get_size(0)
	pet.position = below_position + Vector2i(below_size.x / 2 - 200, max(0, below_size.y / 2 - 300))
	await process_frame
	var handle = DisplayServer.window_get_native_handle(DisplayServer.WINDOW_HANDLE, pet.get_window_id())
	var root_handle = DisplayServer.window_get_native_handle(DisplayServer.WINDOW_HANDLE, 0)
	d.set_window_nonactivating(handle, true)
	d.set_window_all_spaces(handle, true)
	d.set_window_all_spaces(root_handle, true)
	d.window_wheel.connect(func(h, info): if int(h) == int(handle): _log("pet-native", info))
	d.set_window_wheel_events(handle, true)
	await create_timer(1.5).timeout
	_log("ready", {"pid": OS.get_process_id(), "active": d.is_app_active(), "scale": DisplayServer.screen_get_max_scale(), "policy": d.get_prompt_return_state().get("policy_now", "")})
	await create_timer(14.0).timeout
	var before := {"pos": [pet.position.x, pet.position.y], "size": [pet.size.x, pet.size.y]}
	var result = d.set_window_size_anchored(handle, 150.0, 225.0, 0.5, 1.0, true)
	await process_frame
	_log("resize", {"result": result, "before": before, "after": {"pos": [pet.position.x, pet.position.y], "size": [pet.size.x, pet.size.y]}})
	await create_timer(3.0).timeout
	_log("done", {"seen": seen})
	quit(0)
`

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf-8' })
  if (result.status !== 0 && result.status !== 4) throw new Error(`${command} ${args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function lastJson(text) {
  return text
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
}

async function main() {
  if (!process.argv.includes('--slot')) {
    console.error('[proof-wheel] shows windows and sends wheel input: run it only in a slot (--slot).')
    process.exit(1)
  }
  const { executable } = requireGodotExecutable()
  const godotApp = executable.replace(/\/Contents\/MacOS\/[^/]+$/, '')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-wheel-'))
  let pid = 0
  try {
    const helper = path.join(dir, 'prompt-return')
    run('swiftc', ['-O', path.join(here, 'proof/prompt-return.swift'), '-o', helper])
    const before = lastJson(run(helper, ['fullscreen']))[0]
    if (before.locked) {
      console.log(JSON.stringify({ stopped: 'the screen is locked: nothing launched' }))
      process.exitCode = 5
      return
    }
    const project = path.join(dir, 'project')
    fs.mkdirSync(project)
    fs.writeFileSync(
      path.join(project, 'project.godot'),
      `config_version=5

[application]
config/name="WheelProof"

[display]
window/per_pixel_transparency/allowed=true
window/subwindows/embed_subwindows=false

[vue_godot_desktop]
macos/activation_policy="accessory"
macos/launch_in_background=true
`,
    )
    fs.writeFileSync(path.join(project, 'wheel.gd'), script)
    installAddon(project)
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    spawnSync(executable, godotCommandArguments(['--headless', '--path', project, '--import']), { timeout: 180_000 })
    const log = path.join(dir, 'godot.log')
    fs.writeFileSync(log, '')
    // In the background: the app must not be active for this proof.
    run('open', ['-g', '-n', '-a', godotApp, '--stdout', log, '--stderr', log, '--args', '--path', project, '--script', 'res://wheel.gd'])
    const records = []
    const errors = []
    let offset = 0
    let partial = ''
    const read = () => {
      const text = fs.readFileSync(log, 'utf-8')
      const parts = (partial + text.slice(offset)).split('\n')
      offset = text.length
      partial = parts.pop() ?? ''
      for (const line of parts) {
        if (/ERROR|error/.test(line)) errors.push(line.slice(0, 300))
        if (!line.startsWith('VGD_WHEEL ')) continue
        const [, kind, ...rest] = line.split(' ')
        records.push({ ...JSON.parse(rest.join(' ')), source: kind, kind })
      }
    }
    const until = async (kind, seconds) => {
      const deadline = Date.now() + seconds * 1000
      while (Date.now() < deadline) {
        read()
        const found = records.find((record) => record.kind === kind)
        if (found) return found
        await wait(100)
      }
      return null
    }
    const ready = await until('ready', 30)
    if (!ready) throw new Error('the test app did not get ready')
    pid = ready.pid
    const windows = lastJson(run(helper, ['windows', String(pid)]))[0].windows
    const petWindow = windows.find((w) => w.layer > 0)
    const belowWindow = windows.find((w) => w.layer === 0)
    const report = { front: before.front, ready, windows }
    if (!petWindow || !belowWindow) {
      report.stopped = 'the test windows are not on screen (another Space?): no input sent'
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 5
      return
    }
    const inside = { x: petWindow.x + petWindow.w / 2, y: petWindow.y + petWindow.h / 4 }
    const outside = { x: petWindow.x + petWindow.w / 2, y: petWindow.y + petWindow.h * 0.7 }
    const insideBelow =
      outside.x > belowWindow.x && outside.x < belowWindow.x + belowWindow.w && outside.y > belowWindow.y && outside.y < belowWindow.y + belowWindow.h
    if (!insideBelow) {
      report.stopped = 'the outside point is not over the below window: no input sent'
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 5
      return
    }
    const wheelRun = lastJson(run(helper, ['wheel', String(pid), String(inside.x), String(inside.y), String(outside.x), String(outside.y)]))
    report.input = wheelRun
    const resize = await until('resize', 25)
    await wait(500)
    const after = lastJson(run(helper, ['windows', String(pid)]))[0].windows.find((w) => w.layer > 0)
    await until('done', 10)
    read()
    const between = (from, to) => records.filter((record) => record.t >= from && record.t <= to)
    const groups = wheelRun.filter((entry) => entry.event === 'group')
    const doneAt = wheelRun.find((entry) => entry.event === 'done')?.t ?? Date.now() / 1000
    report.groups = groups.map((group, index) => {
      const end = groups[index + 1]?.t ?? doneAt
      const got = between(group.t, end)
      return {
        name: group.name,
        petNative: got.filter((record) => record.kind === 'pet-native').map(({ kind, source, t, ...rest }) => rest),
        petGodot: got.filter((record) => record.kind === 'pet-godot').length,
        below: got.filter((record) => record.kind === 'below').length,
      }
    })
    report.resize = { godot: resize, windowBefore: petWindow, windowAfter: after }
    if (after) {
      report.resize.bottomKept = Math.abs(petWindow.y + petWindow.h - (after.y + after.h)) <= 1
      report.resize.centreKept = Math.abs(petWindow.x + petWindow.w / 2 - (after.x + after.w / 2)) <= 1
    }
    report.frontAfter = lastJson(run(helper, ['fullscreen']))[0].front
    report.seen = records.find((record) => record.kind === 'done')?.seen ?? null
    report.errors = [...new Set(errors)].slice(0, 10)
    report.wheelRecords = records.filter((record) => ['below', 'pet-godot', 'pet-native'].includes(record.kind)).length
    console.log(JSON.stringify(report, null, 2))
  } finally {
    if (pid) spawnSync('kill', [String(pid)])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
