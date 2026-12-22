// Builds the workspace packages that an example app needs: the `build:deps`
// script of each app. In a `turbo run build` Turborepo has already built them
// (`dependsOn: ["^build"]`). To build them again there would rewrite a `dist/`
// folder that another app reads at the same moment.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Turborepo sets TURBO_HASH for each task that it runs.
if (!process.env.TURBO_HASH) {
  const app = process.env.npm_package_name
  if (!app) {
    throw new Error('Run this as an npm script of an app: npm run build:deps')
  }
  const { status, error } = spawnSync(
    'npx',
    ['turbo', 'run', 'build', `--filter=${app}^...`, '--ui=stream'],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  )
  if (error) {
    throw error
  }
  process.exitCode = status ?? 1
}
