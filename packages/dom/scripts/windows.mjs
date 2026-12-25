// Two Godot windows with a page each: real input, dialogs, focus, sizes, and nodes that move between them.
// Needs what `bench.mjs` needs. Runs headless.
import fs from 'node:fs'
import path from 'node:path'
import { createProject, root, runProject, surfaceJob } from './lib.mjs'

await createProject('windows.ts')
// Render functions: the class names are in quotes.
const classes = [...fs.readFileSync(path.join(root, 'bench/windows.ts'), 'utf8').matchAll(/class(?:: '|=")([^'"]+)/g)].flatMap(([, names]) => names.split(' '))
const { job } = await surfaceJob('', classes)
const { answer, log } = await runProject('windows', job)
for (const { name, passed, found } of answer.checks) console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: ${found}`)
if (log.length) console.log([...new Set(log)].slice(0, 10).join('\n'))
if (log.length || answer.checks.some((check) => !check.passed)) process.exitCode = 1
