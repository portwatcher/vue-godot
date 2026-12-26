import assert from 'node:assert/strict'
import test from 'node:test'
import { permutationTest, readMounts, readScroll } from '../scripts/scroll-compare.mjs'

test('two versions on a device: a loss counts, noise and a slow turn do not', () => {
  const turns = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]
  const isNew = turns.map((_, row) => row % 2 === 1)
  const noise = [0.01, -0.02, 0.03, 0, -0.01, 0.02, -0.03, 0.01, 0.02, -0.01, 0, 0.01]
  const p = (loss, turn = 0) => permutationTest(noise.map((value, row) => [value + (isNew[row] ? loss : 0) + turns[row] * turn, noise[(row + 5) % 12]]), isNew, turns, 2000)
  assert.ok(p(0) > 0.2)
  assert.ok(p(0.1) < 0.01)
  // Only a loss counts, and a turn in which everything was slower changes nothing.
  assert.ok(p(-0.1) > 0.2)
  assert.equal(p(0.1, 0.5), p(0.1))
})

test('two versions on a device: the tables are read', () => {
  const scroll = '| hold-all, drag | 271 | 16.7 | 16.7 | 18.3 | 20.4 | 2 |\n| hold-all, fling | 540 | 16.7 | 16.7 | 17.7 | 19.7 | 1 |\n| long-cells | 2657 | 0 | 0 | 5 | 16.68 / 18.01 / 20.69 | 1.44 / 2.28 / 4.11 | 0.72 / 0.95 / 1.58 | 15 / 16 / 18 | 0.59 / 0.9 / 2 | 0 / 0.1 / 0.5 | 79 |'
  assert.deepEqual(readScroll(scroll), { dropped: 3, 'long-cells median': 1.44, 'long-cells 95 %': 2.28 })
  assert.deepEqual(readMounts('## lists: 37 elements on a phone\nfirst mount of each start: 9.9 (layout 5.6, paint 4.1), 5.6 (layout 3.1, paint 2.4) ms'), { lists: [9.9, 5.6] })
})
