// Measures screen capture on this Mac: per picture the capture and processing
// time, the JPEG size and the change measure, at a 5 s and a 15 s period,
// plus the CPU and memory of the Godot process and the CPU of WindowServer
// (sampled with ps every second) against an idle baseline. Headless stock
// Godot with the add-on; no window is shown and no input is sent.
//
// It READS THE REAL SCREEN through ScreenCaptureKit. The pictures stay in
// memory only: no picture is written or sent, only numbers are printed. It
// runs only with VGD_CAPTURE_MEASURE=1, and it never asks for the Screen
// Recording permission: without it, it stops with `not-granted`.
//
//   VGD_CAPTURE_MEASURE=1 node scripts/measure-screen-capture.mjs [--shots 6] [--periods 5,15]
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, requireGodotExecutable } from './lib/godot.mjs'

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const shots = Math.max(1, Number(option('--shots', '6')))
const periods = String(option('--periods', '5,15'))
  .split(',')
  .map((value) => Math.max(1, Number(value)))
const baselineSeconds = 10
// --windowed: the app has a small window (accessory, launched in the
// background so it does not take the front), as the client does: the add-on
// then finds the app in the shareable content and keeps it cached. Headless,
// the app has no window and the content is fetched before every picture.
const windowed = process.argv.includes('--windowed')
// --max WxH: the size box of the pictures (default 640x360).
const [maxWidth, maxHeight] = String(option('--max', '640x360')).split('x').map(Number)

const script = `extends SceneTree

var d
var results := []
var pending := 0
var previous := []

func _init() -> void:
	d = Engine.get_singleton("VueGodotDesktop")
	d.screen_capture_result.connect(_on_result)
	var status = d.screen_capture_status()
	print("VGD_MEASURE status " + JSON.stringify(status))
	if not status.get("granted", false):
		print("VGD_MEASURE stop not-granted")
		quit(2)
		return
	_run()

func _on_result(id, result) -> void:
	pending = id
	results.append(result)

func _wait(seconds: float) -> void:
	await create_timer(seconds).timeout

func _shot(format: String) -> Dictionary:
	var before := results.size()
	var id = d.screen_capture_async({"format": format, "previous": previous, "skip_below": 2.0, "max_width": ${maxWidth}, "max_height": ${maxHeight}})
	while results.size() == before:
		await process_frame
	var result: Dictionary = results[results.size() - 1]
	if result.get("ok", false):
		previous = Array(result["luma"])
	var data: PackedByteArray = result.get("data", PackedByteArray())
	return {"id": id, "ok": result.get("ok", false), "error": result.get("error", ""), "capture_ms": result.get("capture_ms", 0), "process_ms": result.get("process_ms", 0), "total_ms": result.get("total_ms", 0), "bytes": data.size(), "change": result.get("change", -1), "skipped": result.get("skipped", false), "width": result.get("width", 0), "height": result.get("height", 0), "static_memory": OS.get_static_memory_usage()}

func _run() -> void:
	print("VGD_MEASURE phase baseline")
	await _wait(${baselineSeconds})
	for period in ${JSON.stringify(periods)}:
		print("VGD_MEASURE phase period-%s" % period)
		previous = []
		for i in ${shots}:
			var shot = await _shot("jpeg")
			shot["period"] = period
			print("VGD_MEASURE shot " + JSON.stringify(shot))
			await _wait(period)
	print("VGD_MEASURE phase unchanged-none")
	for i in 3:
		var shot = await _shot("none")
		shot["period"] = 0
		print("VGD_MEASURE shot " + JSON.stringify(shot))
	d.screen_capture_release()
	print("VGD_MEASURE done")
	quit(0)
`

// Cumulative CPU time ([[hh:]mm:]ss.cc) in seconds.
function cpuSeconds(text) {
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

function sample(pid) {
  const run = spawnSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], { encoding: 'utf-8' })
  const [rss, time] = (run.stdout ?? '').trim().split(/\s+/)
  return time ? { rssKb: Number(rss), cpuSeconds: cpuSeconds(time), at: Date.now() / 1000 } : null
}

function windowServerPid() {
  const run = spawnSync('pgrep', ['-x', 'WindowServer'], { encoding: 'utf-8' })
  return Number((run.stdout ?? '').trim().split('\n')[0]) || 0
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

async function main() {
  if (process.env.VGD_CAPTURE_MEASURE !== '1') {
    console.error('[measure-screen-capture] reads the real screen: set VGD_CAPTURE_MEASURE=1 to run it.')
    process.exit(1)
  }
  if (process.platform !== 'darwin') {
    console.error('[measure-screen-capture] macOS only.')
    process.exit(1)
  }
  const { executable } = requireGodotExecutable()
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-capture-measure-'))
  try {
    fs.writeFileSync(
      path.join(project, 'project.godot'),
      'config_version=5\n\n[application]\nconfig/name="VueGodotCaptureMeasure"\n' +
        (windowed
          ? // Rendering at 5 fps in low-processor mode (as an idle app): its own CPU stays low.
            '\n[application]\nrun/low_processor_mode=true\nrun/max_fps=5\n' +
            '\n[display]\nwindow/size/viewport_width=160\nwindow/size/viewport_height=90\n' +
            '\n[vue_godot_desktop]\nmacos/launch_in_background=true\nmacos/activation_policy="accessory"\n'
          : ''),
    )
    fs.writeFileSync(path.join(project, 'measure.gd'), script)
    installAddon(project)
    fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
    fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_desktop/vuegodot_desktop.gdextension\n')
    spawnSync(executable, godotCommandArguments(['--headless', '--path', project, '--import']), { timeout: 180_000 })

    const child = spawn(executable, godotCommandArguments([...(windowed ? [] : ['--headless']), '--path', project, '--script', 'res://measure.gd']), {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const windowServer = windowServerPid()
    let phase = 'start'
    const samples = []
    const shotsOut = []
    let buffer = ''
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (!line.startsWith('VGD_MEASURE ')) continue
        const [, kind, ...rest] = line.split(' ')
        if (kind === 'phase') phase = rest.join(' ')
        else if (kind === 'shot') shotsOut.push(JSON.parse(rest.join(' ')))
        else console.log(line)
      }
    })
    const timer = setInterval(() => {
      const godot = sample(child.pid)
      const server = windowServer ? sample(windowServer) : null
      if (godot) samples.push({ phase, godot, server })
    }, 1000)
    const code = await new Promise((resolve) => child.on('exit', resolve))
    clearInterval(timer)

    // CPU per phase from the cumulative CPU time: (last - first) / wall time.
    const byPhase = {}
    for (const entry of samples) (byPhase[entry.phase] ??= []).push(entry)
    const percent = (list, key) => {
      const first = list[0]?.[key]
      const last = list.at(-1)?.[key]
      if (!first || !last || last.at <= first.at) return null
      return Number((((last.cpuSeconds - first.cpuSeconds) / (last.at - first.at)) * 100).toFixed(2))
    }
    const phases = Object.fromEntries(
      Object.entries(byPhase).map(([name, list]) => [
        name,
        {
          seconds: list.length,
          godotCpuPercent: percent(list, 'godot'),
          godotRssMb: Number((Math.max(...list.map((entry) => entry.godot.rssKb)) / 1024).toFixed(1)),
          windowServerCpuPercent: percent(list, 'server'),
        },
      ]),
    )
    const summary = (list) => ({
      pictures: list.length,
      captureMs: Number(mean(list.map((shot) => shot.capture_ms)).toFixed(1)),
      processMs: Number(mean(list.map((shot) => shot.process_ms)).toFixed(1)),
      totalMs: Number(mean(list.map((shot) => shot.total_ms)).toFixed(1)),
      bytes: Math.round(mean(list.filter((shot) => shot.bytes > 0).map((shot) => shot.bytes))),
      skipped: list.filter((shot) => shot.skipped).length,
      failures: list.filter((shot) => !shot.ok).map((shot) => shot.error),
    })
    const report = {
      windowed,
      exitCode: code,
      size: shotsOut.find((shot) => shot.ok) ? `${shotsOut.find((shot) => shot.ok).width}x${shotsOut.find((shot) => shot.ok).height}` : null,
      periods: Object.fromEntries(periods.map((period) => [`${period}s`, summary(shotsOut.filter((shot) => shot.period === period))])),
      unchangedFormatNone: summary(shotsOut.filter((shot) => shot.period === 0)),
      phases,
    }
    console.log(JSON.stringify(report, null, 2))
    process.exit(code === 0 ? 0 : 1)
  } finally {
    fs.rmSync(project, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
