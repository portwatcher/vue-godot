// Exports three releases of the demo for scripts/proof-update.mjs: build/update-<version>.apk.
//   node scripts/export-updates.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { projectDir } from './update-config.mjs'

function run(command, args, version) {
  const { status, error } = spawnSync(command, args, { cwd: projectDir, stdio: 'inherit', env: { ...process.env, DEMO_VERSION: String(version) } })
  if (error) throw error
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${status})`)
}

for (const version of [1, 2, 4]) {
  run('npx', ['vite', 'build', '-c', 'vue/vite.config.ts'], version)
  run(process.execPath, ['scripts/export-android.mjs', 'release'], version)
  fs.renameSync(path.join(projectDir, 'build/android-demo-release.apk'), path.join(projectDir, `build/update-${version}.apk`))
}
