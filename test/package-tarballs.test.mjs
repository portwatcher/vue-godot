import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = process.cwd()
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function publicPackages() {
  return fs
    .readdirSync(path.join(repoRoot, 'packages'))
    .map((name) => path.join(repoRoot, 'packages', name))
    .filter((dir) => fs.existsSync(path.join(dir, 'package.json')))
    .map((dir) => ({ dir, json: JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')) }))
    .filter(({ json }) => json.private !== true)
}

function packedFiles(dir) {
  const result = spawnSync(npmCommand, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: dir,
    encoding: 'utf-8',
  })
  assert.equal(result.status, 0, `npm pack failed in ${dir}:\n${result.stderr}`)
  const parsed = JSON.parse(result.stdout)
  return parsed[0].files.map((entry) => entry.path)
}

// Godot writes *.uid next to scripts it scans (dist/ is scanned through
// node_modules in example apps); they must never reach npm.
test('package tarballs leave out Godot *.uid files', () => {
  for (const { dir, json } of publicPackages()) {
    const distDir = path.join(dir, 'dist')
    const createdDist = !fs.existsSync(distDir)
    fs.mkdirSync(distDir, { recursive: true })
    const probe = path.join(distDir, '__vue_godot_pack_probe.js.uid')
    fs.writeFileSync(probe, 'uid://pack-probe\n')
    try {
      const uidFiles = packedFiles(dir).filter((file) => file.endsWith('.uid'))
      assert.deepEqual(uidFiles, [], `${json.name} would publish ${uidFiles.join(', ')}`)
    } finally {
      fs.rmSync(probe, { force: true })
      if (createdDist) fs.rmSync(distDir, { recursive: true, force: true })
    }
  }
})

// An app's node_modules can sit inside its Godot project; a .gdextension in a
// package would make Godot load a native library a second time.
test('package tarballs carry no loadable Godot extension descriptor', () => {
  for (const { dir, json } of publicPackages()) {
    const descriptors = packedFiles(dir).filter((file) => file.endsWith('.gdextension'))
    assert.deepEqual(descriptors, [], `${json.name} would publish ${descriptors.join(', ')}`)
  }
})
