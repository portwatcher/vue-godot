import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const packageDir = dirname(
  fileURLToPath(new URL('../package.json', import.meta.url)),
)
const dist = join(packageDir, 'dist')
const readData = (file) =>
  JSON.parse(readFileSync(join(packageDir, 'data', file), 'utf-8'))

rmSync(join(dist, 'locales'), { recursive: true, force: true })
const tsc = spawnSync(
  process.execPath,
  [require.resolve('typescript/bin/tsc'), '-p', packageDir],
  { cwd: packageDir, stdio: 'inherit' },
)
if (tsc.status !== 0) process.exit(tsc.status ?? 1)

const emit = (file, value) =>
  writeFileSync(join(dist, file), `export default ${JSON.stringify(value)}\n`)
emit('core-data.js', readData('core.json'))
emit('time-zone-data.js', readData('time-zones.json'))
for (const file of ['core-data.d.ts', 'time-zone-data.d.ts']) {
  writeFileSync(join(dist, file), readFileSync(join(packageDir, 'src', file)))
}

// Each section stays JSON text, so a locale costs almost nothing until it is used.
mkdirSync(join(dist, 'locales'), { recursive: true })
for (const file of readdirSync(join(packageDir, 'data/locales'))) {
  const { locale, ...sections } = readData(`locales/${file}`)
  const texts = Object.entries(sections).map(([name, value]) => [
    name,
    JSON.stringify(value),
  ])
  emit(`locales/${locale}.js`, { locale, ...Object.fromEntries(texts) })
  writeFileSync(
    join(dist, `locales/${locale}.d.ts`),
    "import type { LocaleData } from '../locale-data.js'\ndeclare const data: LocaleData\nexport default data\n",
  )
}
