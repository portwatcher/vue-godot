import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildFontTool, readCollection } from '../scripts/font-tool.mjs'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vgcss-fonts-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
const tool = buildFontTool(folder, ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'])
const options = { skip: tool ? false : 'no C++ compiler' }

const numbers = (...pairs) => Buffer.concat(pairs.map(([value, bytes]) => {
  const out = Buffer.alloc(bytes)
  out.writeUIntBE(value, 0, bytes)
  return out
}))
const wide = (text) => Buffer.from(text, 'utf16le').swap16()

/** A `name` table. Each record is [platform, encoding, language, name, bytes]. */
function names(records) {
  let at = 0
  const heads = records.map(([platform, encoding, language, id, text]) => {
    const head = numbers([platform, 2], [encoding, 2], [language, 2], [id, 2], [text.length, 2], [at, 2])
    at += text.length
    return head
  })
  return Buffer.concat([numbers([0, 2], [records.length, 2], [6 + 12 * records.length, 2]), ...heads, ...records.map((record) => record[4])])
}
const english = (family) => names([[3, 1, 0x409, 1, wide(family)]])

function style(weight) {
  const out = Buffer.alloc(96)
  out.writeUInt16BE(4, 0)
  out.writeUInt16BE(weight, 4)
  return out
}

/** A collection. Faces that have the same Buffer share the table. */
function collection(faces, kind = 0x00010000) {
  let at = 12 + 4 * faces.length
  const starts = faces.map((face) => (at += 12 + 16 * Object.keys(face).length) - 12 - 16 * Object.keys(face).length)
  const places = new Map()
  for (const table of faces.flatMap((face) => Object.values(face))) {
    if (!places.has(table)) {
      places.set(table, at)
      at += Math.ceil(table.length / 4) * 4
    }
  }
  const out = Buffer.alloc(at)
  numbers([0x74746366, 4], [0x00020000, 4], [faces.length, 4], ...starts.map((start) => [start, 4])).copy(out)
  faces.forEach((face, i) => {
    const entries = Object.entries(face)
    numbers([kind, 4], [entries.length, 2], [1, 2], [2, 2], [3, 2]).copy(out, starts[i])
    entries.forEach(([tag, table], t) => {
      const entry = starts[i] + 12 + 16 * t
      out.write(tag, entry, 'latin1')
      numbers([0x1234 + t, 4], [places.get(table), 4], [table.length, 4]).copy(out, entry + 4)
    })
  })
  places.forEach((place, table) => table.copy(out, place))
  return out
}

function run(...args) {
  const result = spawnSync(tool, args.map(String), { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split('\n').map((line) => JSON.parse(line))
}
function save(name, data) {
  const file = path.join(folder, name)
  fs.writeFileSync(file, data)
  return file
}

/** Two weights in two languages. The languages of a weight share the letters, all faces share one small table. */
function family(outlines) {
  const all = { light: Buffer.alloc(5001, 1), bold: Buffer.alloc(6002, 2), post: Buffer.alloc(33, 3) }
  return [['light', 'SC', 300], ['light', 'TC', 300], ['bold', 'SC', 700], ['bold', 'TC', 700]].map(([letters, language, weight]) => ({
    'OS/2': style(weight),
    [outlines]: all[letters],
    // An odd length, so that a table behind it needs filling.
    cmap: Buffer.from(`map of ${letters} ${language}`),
    name: english(`Font ${language}`),
    post: all.post,
    vmtx: Buffer.from(`${weight} down ${language}`),
  }))
}

for (const [ending, outlines, kind] of [['ttc', 'glyf', 0x00010000], ['otc', 'CFF ', 0x4f54544f]]) {
  test(`a part of a .${ending} has the faces with the same letters, and all their tables byte by byte`, options, () => {
    const faces = family(outlines)
    const data = collection(faces, kind)
    const file = save(`family.${ending}`, data)
    const out = path.join(folder, `part.${ending}`)
    for (const [name, weight, face, first] of [['font sc', 400, 0, 0], ['font tc', 100, 1, 0], [' tc', 600, 3, 2], ['', 900, 2, 2], ['font', 700, 2, 2]]) {
      const [answer] = run('part', file, name, weight, out)
      assert.deepEqual([answer.face, answer.first], [face, first], `${name} ${weight}`)
      const part = fs.readFileSync(out)
      assert.equal(part.length, answer.size)
      assert.ok(part.length < data.length * 0.6)
      const members = readCollection(part)
      assert.equal(members.length, 2)
      members.forEach((member, i) => {
        assert.equal(member.kind, kind)
        assert.deepEqual(Object.keys(member.tables), Object.keys(faces[first + i]))
        for (const [tag, table] of Object.entries(member.tables)) {
          assert.equal(table.at % 4, 0)
          assert.ok(table.data.equals(faces[first + i][tag]), `${tag} of face ${first + i}`)
        }
      })
      // The letters are there once.
      assert.equal(members[0].tables[outlines].at, members[1].tables[outlines].at)
    }
  })
}

test('faces that all have the same letters are read as a whole file', options, () => {
  const [a, b] = family('CFF ')
  const out = path.join(folder, 'whole')
  const [answer] = run('part', save('shared.ttc', collection([a, b])), 'font tc', 400, out)
  assert.deepEqual(answer, { face: 1, cost: 100, first: -1, size: 0 })
})

test('the family name is the one that Godot tells', options, () => {
  const face = (records) => ({ 'OS/2': style(400), name: names(records), glyf: Buffer.alloc(100 + records.length) })
  const faces = [
    face([[3, 1, 0x411, 1, wide('日本')], [3, 1, 0x409, 1, wide('English')]]),
    face([[1, 0, 0, 1, Buffer.from('Mac')], [3, 1, 0x411, 1, wide('日本 A')]]),
    face([[1, 0, 0, 1, Buffer.from('Mac')], [3, 1, 0x409, 1, wide('Windows')]]),
    face([[3, 1, 0x411, 1, wide('日本 A')]]),
    face([[0, 3, 0, 1, wide('Unicode')]]),
    face([[3, 1, 0x409, 1, wide('One')], [3, 1, 0x409, 16, wide('Sixteen')]]),
    face([[3, 1, 0x409, 2, wide('Bold')]]),
  ]
  const found = run('list', save('names.ttc', collection(faces))).map((entry) => entry.family)
  assert.deepEqual(found, ['english', 'mac', 'windows', '?? a', 'unicode', 'one', ''])
})

test('a file with anything wrong is not a collection, and nothing reads beyond its end', options, () => {
  const faces = family('glyf')
  const data = collection(faces)
  const changed = (change) => {
    const copy = Buffer.from(data)
    return change(copy) ?? copy
  }
  const first = 12 + 4 * faces.length
  const cases = {
    empty: Buffer.alloc(0),
    short: data.subarray(0, 40),
    'one font': data.subarray(first),
    'no faces': changed((copy) => void copy.writeUInt32BE(0, 8)),
    'too many faces': changed((copy) => void copy.writeUInt32BE(0xffffffff, 8)),
    'a face behind the end': changed((copy) => void copy.writeUInt32BE(data.length - 4, 12)),
    'no tables': changed((copy) => void copy.writeUInt16BE(0, first + 4)),
    'a table behind the end': changed((copy) => void copy.writeUInt32BE(data.length, first + 12 + 16 + 8)),
    'a table that is too long': changed((copy) => void copy.writeUInt32BE(0xffffffff, first + 12 + 16 + 12)),
    'a cut end': data.subarray(0, data.length - 40),
    'no weight': collection(faces.map((face) => ({ ...face, 'OS/2': style(0) }))),
    'no OS/2': collection(faces.map(({ 'OS/2': _, ...rest }) => rest)),
    'a name whose use by Godot is not known': collection(faces.map((face) => ({ ...face, name: names([[3, 1, 0x409, 1, wide('One')], [3, 1, 0x409, 21, wide('Other')]]) }))),
    'no name': collection(faces.map(({ name: _, ...rest }) => rest)),
  }
  for (const [name, broken] of Object.entries(cases)) assert.deepEqual(run('list', save('broken', broken)), [null], name)
  const [{ opened, filled }] = run('break', save('whole.ttc', data), 50_000)
  assert.ok(opened > 500 && filled > 500, `${opened} files opened, ${filled} parts`)
})
