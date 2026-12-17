// Real microphone proof of the add-on's capture (macOS). It opens the real
// microphone for about a minute, so it runs only in a slot the user granted
// (--slot). No input is sent, no sound is played (Godot's audio output is the
// Dummy driver), and no sample leaves the process: the test app reports only
// counts, times and levels.
//
// A Godot app with the add-on (a test project, its own user data) is launched
// through Launch Services and comes to the front with one small window. If
// the microphone permission is undecided it asks once (the user answers the
// system prompt; nothing here touches it) and waits at most 2 minutes. Then:
// - normal: 30 s of 20 ms blocks: time to the first block, the device's
//   format, the mono blocks, levels, the audio clock against the wall clock,
//   no drops;
// - stall: the main thread blocks for 2 s (OS.delay_msec, the app's own
//   stall): the dropped count and the recovery;
// - five stop/start cycles;
// - voice: 10 s with voice processing.
// audio-watch reads from CoreAudio whether the process runs input and whether
// the default input device runs at all, to time each stop to the device's
// release and to check at the end that nothing records.
//
//   node scripts/proof-microphone.mjs --slot
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, requireGodotExecutable } from './lib/godot.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const testScript = `extends SceneTree

var d: Object
var session := 0
var stats := {}
var answers := {}

func now_ms() -> float:
	return Time.get_unix_time_from_system() * 1000.0

func say(kind: String, data: Dictionary) -> void:
	print("VGD_MIC " + kind + " " + JSON.stringify(data))

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	d.microphone_capture_ready.connect(on_ready)
	d.microphone_capture_started.connect(func(id: int, result: Dictionary) -> void: answers[id] = {"result": result, "ms": now_ms()})
	run.call_deferred()

func reset() -> void:
	stats = {"blocks": 0, "frames": 0, "first_ms": -1.0, "first_frames": 0, "last_ms": 0.0, "rms_min": 1000.0, "rms_max": 0.0,
		"rms_sum": 0.0, "peak_max": 0.0, "dropped": 0, "gaps": [], "mono": true, "frame_count": 0, "rate": 0.0, "events": []}

func on_ready(id: int) -> void:
	if session == 0 or id != session:
		return
	var result: Dictionary = d.microphone_capture_drain(session)
	stats["dropped"] = int(result["dropped"])
	for item in result["items"]:
		if item["kind"] != "block":
			stats["events"].append("%s %s %d" % [item["event"], item.get("error", ""), int(item.get("sample_rate", 0))])
			continue
		var frames: PackedVector2Array = item["frames"]
		stats["blocks"] += 1
		stats["frames"] += frames.size()
		if stats["first_ms"] < 0:
			stats["first_ms"] = now_ms()
			stats["first_frames"] = frames.size()
		stats["last_ms"] = now_ms()
		stats["frame_count"] = int(item["frame_count"])
		stats["rate"] = float(item["sample_rate"])
		var rms := float(item["rms"])
		stats["rms_min"] = min(stats["rms_min"], rms)
		stats["rms_max"] = max(stats["rms_max"], rms)
		stats["rms_sum"] += rms
		stats["peak_max"] = max(stats["peak_max"], float(item["peak"]))
		if int(item["dropped_before"]) > 0:
			stats["gaps"].append([stats["blocks"], int(item["dropped_before"])])
		if stats["blocks"] <= 5:
			for v in frames:
				if v.x != v.y:
					stats["mono"] = false

func capture(name: String, options: Dictionary, seconds: float, stall: bool) -> void:
	reset()
	var start_ms := now_ms()
	var started: Dictionary = d.microphone_capture_start(options)
	var start_returned_ms := now_ms()
	if not started.get("ok", false):
		say("run", {"name": name, "started": started, "start_call_ms": start_returned_ms - start_ms})
		return
	session = int(started["session"])
	# The device opens on the add-on's queue: wait for its answer.
	var waited := 0.0
	while not answers.has(session) and waited < 10.0:
		await create_timer(0.005).timeout
		waited += 0.005
	var answer: Dictionary = answers.get(session, {"result": {"ok": false, "error": "no answer"}, "ms": now_ms()})
	if not answer["result"].get("ok", false):
		say("run", {"name": name, "started": answer["result"], "start_call_ms": start_returned_ms - start_ms})
		session = 0
		return
	started.merge(answer["result"], true)
	var running_state: Dictionary = d.microphone_capture_state()
	var stall_info := {}
	if stall:
		await create_timer(2.0).timeout
		stall_info = {"blocks_before": stats["blocks"], "dropped_before": stats["dropped"], "begin_ms": now_ms()}
		OS.delay_msec(2000) # the main thread stops: no frame, no read
		stall_info["end_ms"] = now_ms()
		await create_timer(0.2).timeout
		stall_info["blocks_right_after"] = stats["blocks"]
		stall_info["dropped_right_after"] = stats["dropped"]
		await create_timer(seconds - 2.2).timeout
	else:
		await create_timer(seconds).timeout
	var stop_ms := now_ms()
	d.microphone_capture_stop()
	var stop_returned_ms := now_ms()
	session = 0
	var after_state: Dictionary = d.microphone_capture_state()
	var audio_ms: float = (float(stats["frames"]) - float(stats["first_frames"])) / max(1.0, float(stats["rate"])) * 1000.0
	say("run", {
		"name": name,
		"device": started.get("device", ""), "device_rate": started.get("sample_rate", 0), "device_channels": started.get("channels", 0),
		"block_frames": started.get("block_frames", 0), "queue_blocks": started.get("queue_blocks", 0),
		"start_call_ms": start_returned_ms - start_ms, "answer_ms": float(answer["ms"]) - start_ms,
		"first_block_ms": stats["first_ms"] - start_ms if stats["first_ms"] > 0 else -1,
		"blocks": stats["blocks"], "frame_count": stats["frame_count"], "rate": stats["rate"], "mono": stats["mono"],
		"rms_min": stats["rms_min"], "rms_max": stats["rms_max"], "rms_mean": stats["rms_sum"] / max(1, stats["blocks"]),
		"peak_max": stats["peak_max"], "dropped": stats["dropped"], "gaps": stats["gaps"], "events": stats["events"],
		"audio_ms_between_first_and_last": audio_ms, "wall_ms_between_first_and_last": stats["last_ms"] - stats["first_ms"],
		"wall_ms_start_to_stop": stop_ms - start_ms,
		"app_nap_while_running": running_state.get("app_nap_suppressed", null),
		"listening_while_running": running_state.get("listening_default_device", null),
		"app_nap_after_stop": after_state.get("app_nap_suppressed", null),
		"running_after_stop": after_state.get("running", null),
		"stall": stall_info,
		"stop_ms": stop_ms, "stop_call_ms": stop_returned_ms - stop_ms,
	})

func run() -> void:
	var waited := 0.0
	while not d.is_app_active() and waited < 6.0:
		await create_timer(0.1).timeout
		waited += 0.1
	say("ready", {"pid": OS.get_process_id(), "active": d.is_app_active(), "status": d.microphone_status()})
	await create_timer(1.0).timeout # the watcher starts
	var status: String = d.microphone_status()
	if status == "prompt":
		var answer := [""]
		d.microphone_permission_result.connect(func(value: String) -> void: answer[0] = value, CONNECT_ONE_SHOT)
		say("request", {"active": d.is_app_active(), "ms": now_ms()})
		d.microphone_request()
		var asked := 0.0
		while answer[0] == "" and asked < 120.0:
			await create_timer(0.25).timeout
			asked += 0.25
		status = answer[0] if answer[0] != "" else "no-answer"
		say("permission", {"status": status, "seconds": asked})
	if status != "granted":
		say("stop", {"reason": "permission " + status})
		quit(3)
		return
	await capture("normal", {"block_ms": 20}, 30.0, false)
	await create_timer(1.5).timeout
	await capture("stall", {"block_ms": 20, "max_queue_ms": 1000}, 7.0, true)
	await create_timer(1.5).timeout
	for i in 5:
		await capture("cycle%d" % i, {"block_ms": 20}, 1.0, false)
		await create_timer(0.7).timeout
	await capture("voice", {"block_ms": 20, "voice_processing": true}, 10.0, false)
	await create_timer(1.5).timeout
	say("done", {"state": d.microphone_capture_state()})
	quit(0)
`

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf-8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function lastJson(text) {
  return text
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
    .at(-1)
}

async function main() {
  if (!process.argv.includes('--slot')) {
    console.error('[proof-microphone] opens the real microphone: run it only in a slot the user granted (--slot).')
    process.exit(1)
  }
  if (process.platform !== 'darwin') throw new Error('macOS only')
  const { executable } = requireGodotExecutable()
  const godotApp = executable.replace(/\/Contents\/MacOS\/[^/]+$/, '')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-proof-microphone-'))
  let watcher = null
  let godotPid = 0
  let frontBefore = null
  const watch = []
  try {
    const screenHelper = path.join(dir, 'screen-helper')
    const audioWatch = path.join(dir, 'audio-watch')
    run('swiftc', ['-O', path.join(here, 'proof/screen-helper.swift'), '-o', screenHelper])
    run('swiftc', ['-O', path.join(here, 'proof/audio-watch.swift'), '-o', audioWatch])
    const before = lastJson(run(screenHelper, ['fullscreen']))
    frontBefore = before.front
    if (before.locked === true) {
      console.log(JSON.stringify({ stopped: 'the screen is locked: nothing launched' }))
      process.exitCode = 5
      return
    }
    const project = path.join(dir, 'project')
    fs.mkdirSync(project)
    fs.writeFileSync(
      path.join(project, 'project.godot'),
      'config_version=5\n\n[application]\nconfig/name="MicrophoneProof"\n\n[display]\nwindow/size/viewport_width=360\nwindow/size/viewport_height=120\n',
    )
    fs.writeFileSync(path.join(project, 'mic.gd'), testScript)
    installAddon(project)
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    spawnSync(executable, godotCommandArguments(['--headless', '--path', project, '--import']), { timeout: 180_000 })
    const log = path.join(dir, 'godot.log')
    fs.writeFileSync(log, '')
    // Launch Services: Godot.app is the app that asks (its usage string and
    // audio-input entitlement), not the shell that runs this script.
    run('open', ['-n', '-a', godotApp, '--stdout', log, '--stderr', log, '--args', '--path', project, '--audio-driver', 'Dummy', '--script', 'res://mic.gd'])
    const lines = []
    let offset = 0
    let partial = ''
    const deadline = Date.now() + 6 * 60_000
    while (Date.now() < deadline) {
      const text = fs.readFileSync(log, 'utf-8')
      const fresh = partial + text.slice(offset)
      offset = text.length
      const parts = fresh.split('\n')
      partial = parts.pop() ?? ''
      for (const line of parts) {
        if (!line.startsWith('VGD_MIC ')) continue
        const [, kind, ...rest] = line.split(' ')
        const data = JSON.parse(rest.join(' '))
        lines.push({ kind, ...data })
        if (kind === 'ready') {
          godotPid = data.pid
          watcher = spawn(audioWatch, [String(godotPid), '400'], { stdio: ['ignore', 'pipe', 'inherit'] })
          let buffer = ''
          watcher.stdout.on('data', (chunk) => {
            buffer += chunk
            let index
            while ((index = buffer.indexOf('\n')) >= 0) {
              const entry = buffer.slice(0, index)
              buffer = buffer.slice(index + 1)
              if (entry.trim()) watch.push(JSON.parse(entry))
            }
          })
        }
        if (kind === 'request') console.error('[proof-microphone] the app asked for the microphone: the user answers the prompt')
      }
      if (lines.some((entry) => entry.kind === 'done' || entry.kind === 'stop')) break
      await wait(100)
    }
    // Godot quits after its last line; the watcher ends 1 s after the process.
    const ended = Date.now() + 10_000
    while (Date.now() < ended && !watch.some((entry) => entry.event === 'end')) await wait(100)
    const runs = lines.filter((entry) => entry.kind === 'run')
    // Each stop to the moment CoreAudio says the process runs no input.
    for (const entry of runs) {
      if (!entry.stop_ms) continue
      const stopAt = entry.stop_ms / 1000
      const released = watch.find((state) => state.t >= stopAt - 0.05 && state.input === false)
      const runningBefore = [...watch].reverse().find((state) => state.t < stopAt)
      entry.input_running_before_stop = runningBefore?.input ?? null
      entry.released_after_stop_ms = released ? Math.round((released.t - stopAt) * 1000) : null
    }
    const lastState = [...watch].reverse().find((state) => state.event === 'state')
    console.log(
      JSON.stringify(
        {
          frontBefore,
          godotPid,
          lines: lines.filter((entry) => entry.kind !== 'run'),
          runs,
          watch: watch.map((state) => ({ ...state, t: Number(state.t.toFixed(3)) })),
          finalWatch: lastState ?? null,
        },
        null,
        2,
      ),
    )
  } finally {
    if (godotPid) spawnSync('kill', [String(godotPid)])
    if (watcher) watcher.kill()
    if (frontBefore?.bundle) spawnSync('open', ['-b', frontBefore.bundle])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
