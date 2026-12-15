import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers.mjs'

const p = await import('../dist/hit-region/polygon.js')

const square = (x, y, s) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
]

test('even-odd test of a simple polygon', () => {
  const s = square(0, 0, 10)
  assert.ok(p.pointInPolygon({ x: 5, y: 5 }, s))
  assert.ok(!p.pointInPolygon({ x: 15, y: 5 }, s))
})

test('bridging keeps every piece inside and the gaps outside', () => {
  const pieces = [square(0, 0, 10), square(50, 0, 10), square(0, 50, 10)]
  const joined = p.bridgePolygons(pieces)
  assert.equal(joined.length, 12 + 2 * 2)
  for (const inside of [{ x: 5, y: 5 }, { x: 55, y: 5 }, { x: 5, y: 55 }, { x: 1, y: 9 }, { x: 59, y: 1 }]) {
    assert.ok(p.pointInPolygon(inside, joined), `inside ${JSON.stringify(inside)}`)
  }
  for (const outside of [{ x: 30, y: 5 }, { x: 5, y: 30 }, { x: 30, y: 30 }, { x: 55, y: 55 }, { x: -1, y: 5 }]) {
    assert.ok(!p.pointInPolygon(outside, joined), `outside ${JSON.stringify(outside)}`)
  }
  // Points exactly on the horizontal level of a bridge do not flip parity.
  const firstBridgeY = joined.find((point, i) => i > 0 && point.x === 50)?.y ?? 0
  assert.ok(!p.pointInPolygon({ x: 30, y: firstBridgeY + 0.001 }, joined))
})

test('a hole stays a hole after bridging', () => {
  const outer = square(0, 0, 100)
  const hole = square(40, 40, 20).reverse()
  const joined = p.bridgePolygons([outer, hole])
  assert.ok(p.pointInPolygon({ x: 10, y: 10 }, joined))
  assert.ok(!p.pointInPolygon({ x: 50, y: 50 }, joined))
})

test('union merges overlapping pieces only', () => {
  const merge = (a, b) => {
    const box = (q) => ({ minX: Math.min(...q.map((v) => v.x)), maxX: Math.max(...q.map((v) => v.x)), minY: Math.min(...q.map((v) => v.y)), maxY: Math.max(...q.map((v) => v.y)) })
    const ba = box(a)
    const bb = box(b)
    if (ba.maxX < bb.minX || bb.maxX < ba.minX || ba.maxY < bb.minY || bb.maxY < ba.minY) return [a, b]
    const u = { minX: Math.min(ba.minX, bb.minX), maxX: Math.max(ba.maxX, bb.maxX), minY: Math.min(ba.minY, bb.minY), maxY: Math.max(ba.maxY, bb.maxY) }
    return [square(u.minX, u.minY, Math.max(u.maxX - u.minX, u.maxY - u.minY))]
  }
  let mergeCalls = 0
  const counted = (a, b) => {
    mergeCalls++
    return merge(a, b)
  }
  const result = p.unionPolygons([square(0, 0, 10), square(5, 5, 10), square(100, 100, 10)], counted, () => false)
  assert.equal(result.length, 2)
  assert.equal(mergeCalls, 1, 'far-apart pieces are not sent to merge')
  // Degenerate input is dropped.
  assert.equal(p.unionPolygons([[{ x: 0, y: 0 }, { x: 1, y: 1 }]], merge, () => false).length, 0)
})

test('convex hull, capsule and simplification', () => {
  const hull = p.convexHull([...square(0, 0, 10), { x: 5, y: 5 }, { x: 5, y: 0 }])
  assert.equal(hull.length, 4)
  const capsule = p.capsulePolygon({ x: 0, y: 0 }, 5, { x: 100, y: 0 }, 5, 12)
  assert.ok(p.pointInPolygon({ x: 50, y: 0 }, capsule))
  assert.ok(p.pointInPolygon({ x: 103, y: 0 }, capsule))
  assert.ok(!p.pointInPolygon({ x: 50, y: 6 }, capsule))
  const noisy = [{ x: 0, y: 0 }, { x: 5, y: 0.1 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
  assert.equal(p.simplifyPolygon(noisy, 0.5).length, 4)
  assert.equal(p.simplifyPolygon(square(0, 0, 1), 5).length, 3)
})

test('signatures ignore sub-tolerance jitter', () => {
  const a = square(0, 0, 10)
  const b = a.map((point) => ({ x: point.x + 0.2, y: point.y - 0.2 }))
  assert.equal(p.polygonSignature(a, 1), p.polygonSignature(b, 1))
  assert.notEqual(p.polygonSignature(a, 1), p.polygonSignature(square(0, 0, 12), 1))
})
