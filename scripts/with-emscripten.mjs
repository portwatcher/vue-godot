// Runs a command of this repository in the Emscripten container of the runtime's release, with the Rust of this computer:
//
//   node scripts/with-emscripten.mjs npm run build:native --workspace=packages/css -- --platform web --target all
//
// Godot loads only add-ons whose Emscripten fits the one of its web templates, so all of them are built with this one. Needs
// Docker on Linux x86_64, and for an add-on with a Rust core rustup in the home folder.
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot } from './smoke-utils.mjs'
import { run } from './utils/native-addon.mjs'

/** The same as in `.github/workflows/godot-js-runtime-release.yml`; a test compares them. */
export const EMSCRIPTEN_IMAGE = 'emscripten/emsdk:6.0.12@sha256:77638e6c215a65f25a704c0c831d5c2463a8c0468a58c6cb82489dbe621dfa05'

export function emscriptenArguments(command, { home = os.homedir(), env = process.env, user = `${process.getuid?.()}:${process.getgid?.()}` } = {}) {
  const folder = (name, fallback) => env[name] ?? path.join(home, fallback)
  const [cargo, rustup] = [folder('CARGO_HOME', '.cargo'), folder('RUSTUP_HOME', '.rustup')]
  return [
    'run', '--rm', '--platform', 'linux/amd64', '--network', 'host', '--user', user,
    // Each path is the same inside, because Cargo and SCons keep absolute ones.
    ...[repoRoot, cargo, rustup].flatMap((mount) => ['--volume', `${mount}:${mount}`]),
    // Behind a proxy with its own certificate Cargo needs both.
    ...(env.CARGO_HTTP_CAINFO ? ['--volume', `${env.CARGO_HTTP_CAINFO}:${env.CARGO_HTTP_CAINFO}:ro`, '--env', 'CARGO_HTTP_CAINFO'] : []),
    ...['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'].flatMap((name) => ['--env', name]),
    '--env', `CARGO_HOME=${cargo}`, '--env', `RUSTUP_HOME=${rustup}`, '--env', 'HOME=/tmp',
    '--workdir', repoRoot, EMSCRIPTEN_IMAGE,
    'bash', '-c', `PATH="$PATH:${path.join(cargo, 'bin')}" exec "$@"`, 'bash', ...command,
  ]
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv.slice(2)
  if (!command.length) throw new Error('Usage: with-emscripten.mjs <command> [arguments]')
  run('docker', emscriptenArguments(command))
}
