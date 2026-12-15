// Headless stock-Godot smoke of the vuegodot_desktop add-on: the extension
// loads, registers its singleton and answers the calls that need no display.
// The Keychain round trip uses a test service name and removes its entry.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { godotCommandArguments } from '../../godot-js-runtime/scripts/godot-command.mjs'
import { installAddon, packageRoot, requireGodotExecutable } from './lib/godot.mjs'

const smokeScript = `extends SceneTree

func _init() -> void:
	var report := {}
	report["has_singleton"] = Engine.has_singleton("VueGodotDesktop")
	if report["has_singleton"]:
		var d := Engine.get_singleton("VueGodotDesktop")
		report["version"] = d.get_version()
		report["platform"] = d.get_platform()
		report["computer_name_length"] = d.get_computer_name().length()
		report["features"] = d.get_supported_features()
		report["policy"] = d.get_activation_policy()
		report["launch"] = d.get_launch_info()
		report["hotkeys"] = d.hotkey_count()
		report["login_item"] = d.login_item_status()
		report["microphone"] = d.microphone_status()
		var service := "org.vuegodot.desktop.smoke.%d" % OS.get_process_id()
		report["keychain_set"] = d.keychain_set(service, "smoke", "value-1 \\u2713")
		report["keychain_get"] = d.keychain_get(service, "smoke")
		report["keychain_delete"] = d.keychain_delete(service, "smoke")
		report["keychain_after"] = d.keychain_get(service, "smoke")
		report["invalid_window"] = d.order_out_window(12345)
	print("VGD_SMOKE " + JSON.stringify(report))
	quit()
`

const DOUBLE_LOAD = /already registered/i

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
      { encoding: 'utf-8', timeout: 120_000 },
    )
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
    // CI runners may have no unlocked login keychain: VGD_SMOKE_SKIP_KEYCHAIN=1 skips that part.
    if (process.platform === 'darwin' && process.env.VGD_SMOKE_SKIP_KEYCHAIN !== '1') {
      if (!report.keychain_set?.ok) failures.push(`keychain_set ${JSON.stringify(report.keychain_set)}`)
      if (report.keychain_get?.value !== 'value-1 ✓') failures.push(`keychain_get ${JSON.stringify(report.keychain_get)}`)
      if (!report.keychain_delete?.deleted) failures.push('keychain_delete did not delete')
      if (report.keychain_after?.found !== false) failures.push('keychain entry left behind')
      if (report.invalid_window !== false) failures.push('invalid window handle accepted')
    }
    return { version, report, failures }
  } finally {
    fs.rmSync(project, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { version, report, failures } = runNativeSmoke()
    const packed = runPackedPackageSmoke(requireGodotExecutable().executable)
    if (!packed.singleton) failures.push('packed package: singleton missing')
    if (packed.doubleLoad) failures.push('packed package: Godot loaded the extension twice')
    if (packed.extensionsListed.length !== 1) failures.push(`packed package: extensions ${packed.extensionsListed.join(', ')}`)
    console.log(JSON.stringify({ godot: version, ...report, packedPackageInsideProject: packed }, null, 2))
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
