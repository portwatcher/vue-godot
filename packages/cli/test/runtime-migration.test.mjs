import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { diagnoseProject } from '../dist/doctor.js'
import { migrateRuntimeAddon } from '../dist/integrate.js'
import { migrateRuntimeSettings } from '../dist/runtime-addon.js'

const cliPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../dist/cli.js',
)

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

function read(root, relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf-8')
}

// A project as GodotJS 0.0.x left it: add-on, settings keys, extension list
// and an export preset filter under the old name.
function createGodotJsProject() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vue-godot-runtime-migration-'),
  )
  writeFile(
    path.join(root, 'project.godot'),
    [
      'config_version=5',
      '',
      '[application]',
      '',
      'config/name="Old project"',
      '',
      '[godotjs]',
      '',
      'runtime/memory_limit_mb=96',
      'runtime/maximum_promise_jobs_per_frame=12000',
      '',
      '[rendering]',
      '',
      'renderer/rendering_method="gl_compatibility"',
      '',
    ].join('\n'),
  )
  writeFile(
    path.join(root, 'addons/godotjs/godotjs.gdextension'),
    '[libraries]\nmacos.debug = "res://addons/godotjs/bin/libgodotjs.macos.template_debug.universal.framework"\n',
  )
  writeFile(
    path.join(
      root,
      'addons/godotjs/bin/libgodotjs.macos.template_debug.universal.framework/Info.plist',
    ),
    '',
  )
  writeFile(
    path.join(root, '.godot/extension_list.cfg'),
    'res://addons/godotjs/godotjs.gdextension\nres://addons/other/other.gdextension\n',
  )
  writeFile(
    path.join(root, 'export_presets.cfg'),
    '[preset.0]\n\nname="macOS"\ninclude_filter="addons/godotjs/*"\nexclude_filter=""\n',
  )
  return root
}

function installRuntimeAddon(root) {
  const library =
    'addons/godot_js_runtime/bin/libgodot_js_runtime.macos.template_debug.universal.framework'
  writeFile(
    path.join(root, 'addons/godot_js_runtime/godot_js_runtime.gdextension'),
    `[libraries]\nmacos.debug = "res://${library}"\n`,
  )
  writeFile(path.join(root, library, 'Info.plist'), '')
}

function labels(report) {
  return report.checks.map((check) => `${check.status}: ${check.label}`)
}

test('a GodotJS 0.0.x project: doctor reports it, the migration waits for the new add-on', async () => {
  const root = createGodotJsProject()
  try {
    const report = diagnoseProject({ targetDir: root })
    const found = labels(report)
    // The runtime reads the old keys in every version so far.
    assert.doesNotMatch(
      report.checks
        .find(({ label }) => label.startsWith('Runtime settings use the key'))
        .details.join('\n'),
      /\d+\.\d+\.x/,
    )
    for (const expected of [
      'warning: GodotJS was renamed to godot-js-runtime',
      'warning: Runtime settings use the key from before the rename',
      'warning: The extension list names the old add-on',
      'warning: Export presets name the old add-on folder',
    ]) {
      assert.ok(found.includes(expected), `${expected}\n${found.join('\n')}`)
    }
    assert.ok(
      !found.some((label) => label.includes('Two godot-js-runtime add-ons')),
    )
    assert.ok(!found.includes('warning: godot-js-runtime is not installed'))

    const project = read(root, 'project.godot')
    const lines = []
    const changed = await migrateRuntimeAddon(root, {
      interactive: false,
      log: (line) => lines.push(line),
    })
    assert.equal(changed, false)
    assert.match(lines.join('\n'), /Download the godot-js-runtime ZIP/)
    assert.equal(read(root, 'project.godot'), project)
    assert.ok(
      fs.existsSync(path.join(root, 'addons/godotjs/godotjs.gdextension')),
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('both add-ons: doctor reports an error, the migration renames and deletes the old one', async () => {
  const root = createGodotJsProject()
  try {
    installRuntimeAddon(root)
    const before = diagnoseProject({ targetDir: root })
    assert.ok(
      labels(before).includes(
        'error: Two godot-js-runtime add-ons are installed',
      ),
      labels(before).join('\n'),
    )

    const lines = []
    const changed = await migrateRuntimeAddon(root, {
      yes: true,
      log: (line) => lines.push(line),
    })
    assert.equal(changed, true)
    const project = read(root, 'project.godot')
    assert.doesNotMatch(project, /\[godotjs\]/)
    assert.match(
      project,
      /\[godot_js_runtime\]\n\nruntime\/memory_limit_mb=96\nruntime\/maximum_promise_jobs_per_frame=12000\n/,
    )
    assert.equal(
      read(root, '.godot/extension_list.cfg'),
      'res://addons/godot_js_runtime/godot_js_runtime.gdextension\nres://addons/other/other.gdextension\n',
    )
    assert.match(
      read(root, 'export_presets.cfg'),
      /include_filter="addons\/godot_js_runtime\/\*"/,
    )
    assert.ok(!fs.existsSync(path.join(root, 'addons/godotjs')))
    assert.ok(
      fs.existsSync(
        path.join(root, 'addons/godot_js_runtime/godot_js_runtime.gdextension'),
      ),
    )
    assert.match(lines.join('\n'), /deleted addons\/godotjs/)

    const after = labels(diagnoseProject({ targetDir: root }))
    assert.ok(
      after.includes('ok: godot-js-runtime installation verified'),
      after.join('\n'),
    )
    for (const label of after) {
      assert.doesNotMatch(
        label,
        /GodotJS|before the rename|old add-on|Two godot-js-runtime/,
      )
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('without --yes and without a terminal the old add-on folder stays', async () => {
  const root = createGodotJsProject()
  try {
    installRuntimeAddon(root)
    const lines = []
    await migrateRuntimeAddon(root, {
      interactive: false,
      log: (line) => lines.push(line),
    })
    assert.ok(
      fs.existsSync(path.join(root, 'addons/godotjs/godotjs.gdextension')),
    )
    assert.match(read(root, 'project.godot'), /\[godot_js_runtime\]/)
    assert.match(lines.join('\n'), /kept addons\/godotjs/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings in both sections merge; the new section keeps its values', () => {
  const migrated = migrateRuntimeSettings(
    [
      '[godotjs]',
      '',
      'runtime/memory_limit_mb=96',
      'runtime/maximum_stack_size_kb=768',
      '',
      '[godot_js_runtime]',
      '',
      'runtime/memory_limit_mb=256',
      '',
      '[rendering]',
      '',
    ].join('\n'),
  )
  assert.equal(
    migrated,
    [
      '[godot_js_runtime]',
      '',
      'runtime/memory_limit_mb=256',
      'runtime/maximum_stack_size_kb=768',
      '',
      '[rendering]',
      '',
    ].join('\n'),
  )
})

test('vue-godot integrate --migrate-runtime migrates without scaffolding vue/', () => {
  const root = createGodotJsProject()
  try {
    installRuntimeAddon(root)
    const result = spawnSync(
      process.execPath,
      [cliPath, 'integrate', root, '--migrate-runtime', '--yes'],
      { encoding: 'utf-8' },
    )
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /migrated project\.godot/)
    assert.ok(!fs.existsSync(path.join(root, 'addons/godotjs')))
    assert.ok(!fs.existsSync(path.join(root, 'vue')))

    const again = spawnSync(
      process.execPath,
      [cliPath, 'integrate', root, '--migrate-runtime'],
      { encoding: 'utf-8' },
    )
    assert.equal(again.status, 0, again.stderr || again.stdout)
    assert.match(again.stdout, /Nothing to migrate/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
