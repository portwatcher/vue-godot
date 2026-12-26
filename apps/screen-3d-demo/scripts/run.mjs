// Builds this project with its add-ons and runs it without a window, for `smoke.mjs` and `bench.mjs`.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowless } from '../../../packages/css/scripts/windowless.mjs'
import { godotCommandArguments, npmCommand, resolveGodotCommand, run, runAsync } from '../../../scripts/smoke-utils.mjs'
import { prepareAddons } from './prepare-addons.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const godot = resolveGodotCommand()

export async function prepareDemo() {
  run(npmCommand, ['run', 'build'], { cwd: project })
  prepareAddons()
  run(godot, godotCommandArguments(['--headless', '--path', project, '--import']))
}

/** Resolves to what Godot printed. It draws only with a `renderer`, and shows no window then on a Mac. */
export async function runDemo({ env, renderer = null, size = [1280, 720], godotArguments = [], timeout = 90_000 }) {
  const args = godotCommandArguments([
    ...(renderer ? ['--rendering-method', renderer] : ['--headless']),
    '--audio-driver',
    'Dummy',
    ...godotArguments,
    '--path',
    project,
  ])
  const [command, all] = renderer ? windowless(godot, args, size) : [godot, args]
  const { stdout, stderr } = await runAsync(command, all, {
    allowFailure: true,
    timeout,
    env: { ...process.env, RENDERER: renderer ?? '', ...env },
  })
  return `${stdout}\n${stderr}`
}
