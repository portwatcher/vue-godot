// A page in a window of a desktop computer: real mouse and keys, lists, menus.
// Needs what `bench.mjs` needs. Runs headless; `--draw` also takes pictures.
import fs from 'node:fs'
import path from 'node:path'
import { artifacts, createProject, report, root, runProject, surfaceJob } from './lib.mjs'

await createProject('desktop.ts')
const { job } = await surfaceJob(fs.readFileSync(path.join(root, 'bench/desktop.ts'), 'utf8'))
report(await runProject('desktop', { ...job, picture: path.join(artifacts, 'desktop.png') }, { window: process.argv.includes('--draw') }))
