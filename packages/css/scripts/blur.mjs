// Shows that a picture with `filter: blur()` never appears sharp, not for one frame, and what it costs.
//
//   GODOT_BIN=… node scripts/blur.mjs [--cards 12] [--texture 960x1280]
//
// Opens a window. Each step changes the page, and every frame after it is read back.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { printBlur } from './bench-report.mjs'
import { blurPage, runGodot } from './lib.mjs'

const { values } = parseArgs({ options: { cards: { type: 'string', default: '12' }, texture: { type: 'string', default: '960x1280' } } })
const job = await blurPage(Number(values.cards), values.texture.split('x').map(Number))
const { log, ...result } = runGodot(job, { window: true })
printBlur(result, job.cards.length)
assert.deepEqual(log, [])
