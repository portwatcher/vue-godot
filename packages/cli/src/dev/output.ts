import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DEV_FILES, DEV_FOLDER, type DevManifest, STUB_MARK } from './protocol.js'

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12)

/** Writes a file in one step, so a reader never sees half of it. */
export function writeWhole(file: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const waiting = `${file}.${process.pid}.tmp`
  fs.writeFileSync(waiting, content)
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.renameSync(waiting, file)
    } catch (error) {
      // Windows refuses this while the app reads the old file, or a virus scanner the new one.
      if (attempt === 200) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
}

/** A file name for the address of a module. Two addresses never share one. */
export function moduleFile(url: string): string {
  const plain = url.replace(/^\/+/, '').replace(/[?#].*$/s, '')
  const inside = plain.startsWith('@') ? path.posix.basename(plain) : plain
  const safe = inside
    .split('/')
    .map((part) => part.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_'))
    .join('/')
  return `${DEV_FILES.modules}/${safe}${`/${safe}` === url ? '' : `-${hashOf(url)}`}.js`
}

export interface StubOptions {
  /** The script that the scenes use, below the output folder. */
  fileName: string
  /** The address of the module that it stands for. */
  entry: string
  /** The folder of the manifest, as a `res://` address. */
  folder: string
}

/** The script that takes the place of a bundle. It never changes, so the editor has nothing to reload for it. */
export function stubSource({ fileName, entry, folder }: StubOptions): string {
  const up = '../'.repeat(fileName.split('/').length - 1) || './'
  return `/*! godot-js-runtime:format=commonjs */
'use strict'
// ${STUB_MARK}: the modules of the app are in ${folder}. \`npm run build\` writes the bundle here again.
if (!require('godot').FileAccess.file_exists(${JSON.stringify(`${folder}/${DEV_FILES.client}/index.js`)})) {
  throw new Error('This is the development build of the app, and its files are missing. Run "npm run build" before you export.')
}
module.exports = require(${JSON.stringify(`${up}${DEV_FOLDER}/${DEV_FILES.client}/index.js`)}).open(${JSON.stringify({ folder, script: `${folder.slice(0, -DEV_FOLDER.length)}${fileName}`, entry })})
`
}

export interface WrittenModule {
  code: string
  map: string | null
}

/** The output folder during development. Writes only what changed, and the manifest last. */
export class DevOutput {
  private readonly folder: string
  private readonly written = new Map<string, string>()
  /** Scripts of the build before this one. The app can still read them. */
  private leaving: string[] = []
  /** What the last manifest says. */
  private said = ''

  constructor(
    readonly directory: string,
    private readonly stubs: ReadonlyMap<string, string>,
    private readonly client: string,
  ) {
    this.folder = path.join(directory, DEV_FOLDER)
  }

  /** Another command, such as a build, can empty the folder at any time. */
  private isWhole(): boolean {
    return (
      fs.existsSync(path.join(this.folder, DEV_FILES.build)) &&
      [...this.stubs].every(([name, source]) => {
        const file = path.join(this.directory, name)
        return fs.existsSync(file) && fs.readFileSync(file, 'utf-8') === source
      })
    )
  }

  private start(): void {
    this.written.clear()
    this.leaving = []
    fs.rmSync(this.folder, { recursive: true, force: true })
    fs.mkdirSync(this.folder, { recursive: true })
    // The editor must not import these files, and an export must not contain them. Git and Tailwind have nothing to find here either.
    fs.writeFileSync(path.join(this.folder, '.gdignore'), '')
    fs.writeFileSync(path.join(this.folder, '.gitignore'), '*\n')
    fs.cpSync(this.client, path.join(this.folder, DEV_FILES.client), { recursive: true })
  }

  /** False when the app has all of this already. */
  write(manifest: DevManifest, modules: ReadonlyMap<string, WrittenModule>): boolean {
    const whole = this.isWhole() && this.said !== ''
    // Some editors save in two steps. The app must not try code twice that it could not use.
    const says = JSON.stringify([manifest.modules, manifest.error])
    if (whole && says === this.said) return false
    if (!whole) this.start()
    // Until the end: when a write fails, the next build writes all of it again.
    this.said = ''
    const files = new Set<string>()
    for (const [url, { file, version }] of Object.entries(manifest.modules)) {
      files.add(file)
      const module = modules.get(url)
      if (!module || this.written.get(file) === version) continue
      const target = path.join(this.folder, file)
      if (module.map) writeWhole(`${target}.map`, module.map)
      writeWhole(target, module.code)
      this.written.set(file, version)
    }
    writeWhole(path.join(this.folder, DEV_FILES.manifest), JSON.stringify(manifest))
    // The client looks only at this one all the time.
    writeWhole(path.join(this.folder, DEV_FILES.build), manifest.build)
    // Last at the start: the scripts of a running editor are the stubs.
    if (!whole) for (const [name, source] of this.stubs) writeWhole(path.join(this.directory, name), source)

    for (const file of this.leaving) {
      if (files.has(file)) continue
      this.written.delete(file)
      for (const end of ['', '.map']) fs.rmSync(path.join(this.folder, file + end), { force: true })
    }
    this.leaving = [...this.written.keys()].filter((file) => !files.has(file))
    this.said = says
    return true
  }
}
