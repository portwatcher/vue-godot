// Runs workloads/features.js in every engine and writes results/features.{json,md}.
//   node scripts/features.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bin = path.join(root, 'build', 'bin')
const node = path.join(root, '.vendor', 'node', 'bin', 'node')
const prelude = path.join(root, 'workloads', 'prelude.js')
const features = path.join(root, 'workloads', 'features.js')
const engines = [
  ['quickjs-ng', bin + '/host_qjs', []],
  ['primjs', bin + '/host_primjs', []],
  ['hermes', bin + '/host_hermes', []],
  ['jsc', bin + '/host_jsc_jit', []],
  ['v8', node, [path.join(root, 'harness', 'run-v8.cjs'), 'v8']],
]
const table = {}
for (const [id, command, prefix] of engines) {
  const result = spawnSync(command, [...prefix, prelude, features], {
    encoding: 'utf-8',
    timeout: 60_000,
  })
  const line = (result.stdout ?? '')
    .split('\n')
    .find((entry) => entry.startsWith('@@'))
  table[id] = line
    ? JSON.parse(line.slice(2)).result
    : { error: (result.stderr || '').slice(0, 200) }
}
fs.mkdirSync(path.join(root, 'results'), { recursive: true })
fs.writeFileSync(
  path.join(root, 'results', 'features.json'),
  JSON.stringify(table, null, 2),
)
const ids = Object.keys(table)
const names = [...new Set(ids.flatMap((id) => Object.keys(table[id])))]
let markdown = `| probe | ${ids.join(' | ')} |\n| --- | ${ids.map(() => '---').join(' | ')} |\n`
for (const name of names) {
  markdown += `| ${name} | ${ids.map((id) => String(table[id][name] ?? '-').replace(/\|/g, '/')).join(' | ')} |\n`
}
fs.writeFileSync(path.join(root, 'results', 'features.md'), markdown)
console.log(markdown)
