// A page of a desktop app for checks with a real mouse and real keys: wheel, IME, file dialog, a small window, the tray.
//
//   node scripts/by-hand.mjs [--check] [options of Godot]
//
// It opens two windows and stays until the user quits. The log and the pictures of both windows are in `.artifacts/by-hand`.
// `--check` looks at both windows and quits; with `--headless` it needs no display.
// Needs what `bench.mjs` needs and the native build of `packages/desktop`, on macOS or Windows.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { artifacts, createProject, project, root, surfaceJob } from './lib.mjs'

const check = process.argv.includes('--check')
const godotOptions = process.argv.slice(2).filter((option) => option !== '--check')
const folder = path.join(artifacts, 'by-hand')
fs.rmSync(folder, { recursive: true, force: true })
fs.mkdirSync(folder, { recursive: true })

await createProject('by-hand.ts', {
  addons: [[path.resolve(root, '../desktop/addon/vuegodot_desktop'), 'vuegodot_desktop']],
  settings: '[display]\nwindow/per_pixel_transparency/allowed=true\nwindow/subwindows/embed_subwindows=false\n',
})
// Render functions: the class names are in quotes.
const source = fs.readFileSync(path.join(root, 'bench/by-hand.ts'), 'utf8')
const { job } = await surfaceJob('', [...source.matchAll(/class: '([^']+)'/g)].flatMap(([, names]) => names.split(' ')))
const jobFile = path.join(folder, 'job.json')
fs.writeFileSync(jobFile, JSON.stringify({ ...job, folder, check }))

const child = spawn(process.env.GODOT_BIN, ['--path', project, ...godotOptions, '--', jobFile], { stdio: 'inherit', timeout: check ? 60_000 : 0 })
const status = await new Promise((done, fail) => child.on('error', fail).on('close', (code, signal) => done(code ?? signal)))
const log = path.join(folder, 'log.jsonl')
const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
console.log(`${log}: ${lines.length} lines, Godot ended with ${status}`)
if (check) {
  const answer = lines.find(({ event }) => event === 'check')
  console.log(JSON.stringify(lines.find(({ event }) => event === 'start')))
  console.log(answer ? JSON.stringify(answer) : 'NOT OK no answer')
  if (!answer?.passed || status !== 0) process.exitCode = 1
}
