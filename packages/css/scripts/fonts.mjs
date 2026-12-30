// Checks the reader of font collections with the fonts of this computer: the names that it reads, and every letter of a
// part against the same face in the whole file.
//
//   GODOT_BIN=… node scripts/fonts.mjs [file …] [--letters PingFang,Hiragino]
//
// Without files it takes the collections of the system. All of them get the test of the names and of the tables byte by
// byte. `--letters` names the ones where Godot also compares each letter, which takes about a minute for 100 MB.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { artifacts, packageRoot } from './lib.mjs'
import { buildFontTool, readCollection } from './font-tool.mjs'

const FOLDERS = ['/System/Library/Fonts', '/System/Library/AssetsV2', '/usr/share/fonts']
const { values, positionals } = parseArgs({ allowPositionals: true, options: { letters: { type: 'string', default: 'PingFang,Hiragino Sans GB,AppleSDGothicNeo' } } })
const chosen = values.letters.split(',').filter(Boolean)

const find = (folder) =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) return folder.endsWith('AssetsV2') && !entry.name.includes('MobileAsset_Font') ? [] : find(file)
    return /\.(ttc|otc)$/i.test(entry.name) ? [file] : []
  })
const files = positionals.length ? positionals.map((file) => path.resolve(file)) : FOLDERS.filter((folder) => fs.existsSync(folder)).flatMap(find)

const folder = path.join(artifacts, 'fonts')
fs.rmSync(folder, { recursive: true, force: true })
fs.mkdirSync(folder, { recursive: true })
const tool = buildFontTool(folder, ['-O2']) ?? assert.fail('no C++ compiler')
const run = (...args) => {
  const { status, stdout, stderr } = spawnSync(tool, args.map(String), { encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  return stdout.trim().split('\n').map((line) => JSON.parse(line))
}

/** Runs `fonts.gd`. */
function ask(name, list) {
  const [job, out] = [path.join(folder, `${name}.job.json`), path.join(folder, `${name}.out.json`)]
  fs.writeFileSync(job, JSON.stringify({ files: list, out }))
  fs.writeFileSync(path.join(folder, 'project.godot'), 'config_version=5\n')
  fs.copyFileSync(path.join(packageRoot, 'scripts/fonts.gd'), path.join(folder, 'fonts.gd'))
  const godot = process.env.GODOT_BIN ?? assert.fail('Set GODOT_BIN to a Godot binary')
  const { stdout, stderr } = spawnSync(godot, ['--headless', '--path', folder, '--script', 'res://fonts.gd', '--', job], { encoding: 'utf8', maxBuffer: 1 << 28 })
  assert.ok(fs.existsSync(out), `Godot gave no answer\n${stdout}\n${stderr}`)
  return JSON.parse(fs.readFileSync(out, 'utf8'))
}

const known = files.map((file) => ({ path: file, faces: run('list', file).filter(Boolean) }))
const read = known.filter((file) => file.faces.length)
ask('names', read.map((file) => ({ path: file.path }))).forEach(({ names }, i) => {
  assert.deepEqual(read[i].faces.map((face) => face.family), names, read[i].path)
})
const count = read.reduce((sum, file) => sum + file.faces.length, 0)
console.log(`${files.length} collections, ${read.length} that can be read in parts, ${count} faces: the names are the ones of Godot`)
for (const file of known) if (!file.faces.length) console.log(`  read as a whole: ${file.path}`)

const pairs = []
const sizes = []
for (const [f, file] of read.entries()) {
  const data = fs.readFileSync(file.path)
  const originals = readCollection(data)
  const seen = new Set()
  for (const { family, weight } of file.faces) {
    const target = path.join(folder, `${f}-${family}-${weight}.part`)
    const [{ face, first, size }] = run('part', file.path, family, weight, target)
    if (first < 0 || seen.has(first)) {
      fs.rmSync(target)
      continue
    }
    seen.add(first)
    const members = file.faces.flatMap((other, i) => (other.outlines === file.faces[face].outlines ? [i] : []))
    const part = readCollection(fs.readFileSync(target))
    assert.equal(part.length, members.length)
    part.forEach((member, i) => {
      const original = originals[members[i]]
      assert.equal(member.kind, original.kind)
      assert.deepEqual(Object.keys(member.tables), Object.keys(original.tables))
      for (const [tag, table] of Object.entries(member.tables)) assert.ok(table.data.equals(original.tables[tag].data) && table.checksum === original.tables[tag].checksum, `${file.path} ${tag}`)
    })
    sizes.push([size, data.length])
    const compared = chosen.some((name) => path.basename(file.path).startsWith(name))
    if (compared) members.forEach((original, member) => pairs.push({ path: file.path, face: original, part: target, member }))
    else fs.rmSync(target)
  }
}
console.log(`${sizes.length} parts: every table of every face is the same byte by byte`)

const answers = pairs.length ? ask('letters', pairs) : []
const failures = answers.filter((answer) => answer.different.length)
answers.forEach((answer, i) => console.log(`${path.basename(pairs[i].path)} ${read.find((file) => file.path === pairs[i].path).faces[pairs[i].face].family} ${pairs[i].face}: ${answer.letters} letters, ${answer.lines} lines, ${answer.features} features, ${answer.axes} axes, ${answer.different.length} differences ${answer.different.slice(0, 8).join(' ')}`))
console.log(`${answers.reduce((sum, answer) => sum + answer.letters, 0)} letters compared, ${failures.length} faces with a difference`)
fs.rmSync(folder, { recursive: true, force: true })
process.exitCode = failures.length ? 1 : 0
