// Compiles a TypeScript file as an app without the types of a browser does.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const tscBin = createRequire(import.meta.url).resolve('typescript/bin/tsc')
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

/** Returns the errors of the compiler, or an empty string. `name` is a folder below .cache. */
export function checkTypes(name, source) {
  const fixtureDir = join(repoRoot, '.cache', name)
  rmSync(fixtureDir, { recursive: true, force: true })
  mkdirSync(fixtureDir, { recursive: true })
  const tsconfig = {
    compilerOptions: {
      target: 'ES2020',
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      noEmit: true,
      lib: ['ES2020'],
      types: [],
    },
    include: ['index.ts'],
  }
  writeFileSync(join(fixtureDir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))
  writeFileSync(join(fixtureDir, 'index.ts'), source)
  const result = spawnSync(process.execPath, [tscBin, '-p', fixtureDir], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  return result.status === 0 ? '' : `${result.stdout}\n${result.stderr}`
}
