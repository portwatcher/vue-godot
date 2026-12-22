import assert from 'node:assert/strict'
import test from 'node:test'

import { parseBaselineLog, toRows } from '../scripts/bench-android.mjs'

const line = (time, event) =>
  `        ${time}  4242  4260 I godot   : [godot-js-runtime][console.log][res://dist/main.js:1] [baseline] ${JSON.stringify(event)}`

test('reads baseline events with their device time', () => {
  const events = parseBaselineLog(
    [
      '--------- beginning of main',
      line('1700000000.250', { event: 'mounted', mountMs: 12 }),
      '        1700000000.300  4242  4260 I godot   : another line',
      line('1700000001.000', { event: 'first-frame', ms: 800 }),
    ].join('\n'),
  )
  assert.deepEqual(events, [
    { atMs: 1700000000250, event: 'mounted', mountMs: 12 },
    { atMs: 1700000001000, event: 'first-frame', ms: 800 },
  ])
})

test('uses the median start and keeps the result of each phase', () => {
  const start = (displayedMs) => ({
    displayedMs,
    firstFrameMs: displayedMs + 100,
    mountMs: 1,
    runtimeInitMs: 2,
    moduleEvaluationMs: 3,
  })
  const rows = new Map(
    toRows({
      apkBytes: 30_000_000,
      pssKb: 2048,
      starts: [start(900), start(500), start(700)],
      events: [
        { event: 'frames', name: 'idle', fps: 60, p95Ms: 17 },
        { event: 'mount', name: 'virtual list', ms: 40 },
        { event: 'loops', atMs: 1, frames: 5, 'integer loop': 90 },
      ],
    }),
  )
  assert.equal(rows.get('Activity displayed, ms'), 700)
  assert.equal(rows.get('PSS at the end, MB'), 2)
  assert.equal(rows.get('idle: fps'), 60)
  assert.equal(rows.get('mount virtual list, ms'), 40)
  assert.equal(rows.get('integer loop, ms'), 90)
  assert.equal(rows.has('frames, ms'), false)
})
