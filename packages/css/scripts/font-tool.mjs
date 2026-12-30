// The reader of font collections as a program, and a second reader to check it with.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../test/font-collection.cpp')

/** Builds `test/font-collection.cpp` into a folder. Undefined on a computer without a compiler. */
export function buildFontTool(folder, flags = []) {
  if (process.platform === 'win32') return undefined
  const program = path.join(folder, 'font-collection')
  const result = spawnSync('c++', ['-std=c++17', '-O1', '-Wall', '-Wextra', '-Werror', ...flags, source, '-o', program], { encoding: 'utf8' })
  if (result.error?.code === 'ENOENT') return undefined
  if (result.status !== 0) throw new Error(result.stderr)
  return program
}

/** The faces of a collection: the kind of font, and each table by its tag. */
export function readCollection(data) {
  return Array.from({ length: data.readUInt32BE(8) }, (_, i) => {
    const start = data.readUInt32BE(12 + 4 * i)
    const tables = {}
    for (let t = 0; t < data.readUInt16BE(start + 4); t++) {
      const entry = start + 12 + 16 * t
      const [at, length] = [data.readUInt32BE(entry + 8), data.readUInt32BE(entry + 12)]
      tables[data.toString('latin1', entry, entry + 4)] = { at, checksum: data.readUInt32BE(entry + 4), data: data.subarray(at, at + length) }
    }
    return { kind: data.readUInt32BE(start), tables }
  })
}
