// Runs Godot on a Mac so that it draws, but shows no window and no icon in the Dock and does not come to the front.
//
//   node scripts/windowless.mjs 412x915 /path/to/Godot [arguments of Godot]
//
// This is the mode of the game view in the editor: Godot draws into a layer that another process can show, and gets its
// size over the connection of the debugger. This process stands in for the editor. It needs an editor build of Godot.
// macOS gives an app an icon until Godot takes it away, so the first run makes a copy of the app that says from the start
// that it stays in the background. It is in ~/Library/Caches/vue-godot, and takes no space until one of the two changes.
// Godot ends when this process ends. On other systems Godot runs as it is.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(import.meta.url)

/** The command and the arguments that run Godot without a window. */
export function windowless(godot, args, [width, height]) {
  return process.platform === 'darwin' ? [process.execPath, [file, `${width}x${height}`, godot, ...args]] : [godot, ['--resolution', `${width}x${height}`, ...args]]
}

// The binary form of Godot's Variant: the number of the type, then the value.
const TYPE = { int: 2, string: 4, vector2i: 6, array: 28 }
const words = (...values) => Buffer.from(Int32Array.from(values).buffer)
const text = (value) => {
  const bytes = Buffer.from(value)
  return Buffer.concat([words(TYPE.string, bytes.length), bytes, Buffer.alloc(-bytes.length & 3)])
}
const list = (...items) => Buffer.concat([words(TYPE.array, items.length), ...items])
const MAIN_THREAD = 1
const message = (name, ...values) => {
  const body = list(text(name), words(TYPE.int, MAIN_THREAD), list(...values))
  return Buffer.concat([words(body.length), body])
}

/** The program of the copy that stays in the background. The home folder is that of the user, also when HOME is another one. */
function inBackground(godot) {
  const program = fs.realpathSync(godot)
  const app = path.dirname(path.dirname(path.dirname(program)))
  if (!app.endsWith('.app')) return program
  const { mtimeMs, size } = fs.statSync(program)
  const key = createHash('sha256').update(JSON.stringify([program, mtimeMs, size])).digest('hex').slice(0, 12)
  const folder = path.join(os.userInfo().homedir, 'Library/Caches/vue-godot')
  const copy = path.join(folder, `Godot-${key}.app`)
  if (!fs.existsSync(copy)) {
    fs.mkdirSync(folder, { recursive: true })
    const work = fs.mkdtempSync(path.join(folder, 'new-'))
    const made = path.join(work, 'Godot.app')
    const plist = path.join(made, 'Contents/Info.plist')
    execFileSync('/bin/cp', ['-cR', app, made])
    execFileSync('/usr/bin/plutil', ['-replace', 'LSBackgroundOnly', '-bool', 'true', plist])
    // Finder must not open projects with the copy.
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'org.vuegodot.windowless', plist])
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleDocumentTypes', '-json', '[]', plist])
    // The signature covers the file that changed. It keeps the rights to load add-ons and to compile scripts.
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements,flags', made], { stdio: 'pipe' })
    try {
      fs.renameSync(made, copy)
    } catch (error) {
      // Another run was faster.
      if (!fs.existsSync(copy)) throw error
    }
    fs.rmSync(work, { recursive: true, force: true })
  }
  return path.join(copy, path.relative(app, program))
}

if (process.argv[1] && path.resolve(process.argv[1]) === file) {
  const [size, godot, ...args] = process.argv.slice(2)
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    // What Godot says is on its output too.
    socket.resume()
    socket.write(message('embed:window_size', words(TYPE.vector2i, ...size.split('x').map(Number))))
  })
  server.listen(0, '127.0.0.1', () => {
    const debug = ['--remote-debug', `tcp://127.0.0.1:${server.address().port}`, '--ignore-error-breaks']
    const child = spawn(inBackground(godot), ['--embedded', ...debug, '--wid', '1', '--editor-pid', String(process.pid), ...args], { stdio: 'inherit' })
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill('SIGKILL'))
    child.on('error', (error) => {
      console.error(error.message)
      process.exit(1)
    })
    // The pipe closes when this process ends in any way, also by a signal that it cannot catch.
    const guard = spawn('/bin/sh', ['-c', 'read -r _; kill -9 "$1" 2>/dev/null', 'sh', String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], detached: true })
    child.on('exit', (code) => {
      guard.kill('SIGKILL')
      process.exit(code ?? 1)
    })
  })
}
