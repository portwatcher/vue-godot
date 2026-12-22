// Fixed amounts of work, so times on two machines compare directly.
import { h } from '@vue/runtime-core'
import { Time, type Control } from 'godot'

function integerLoop(): number {
  let sum = 0
  for (let index = 0; index < 5_000_000; index++) sum = (sum + index * 7) | 0
  return sum
}

function floatLoop(): number {
  let sum = 0
  for (let index = 1; index < 2_000_000; index++)
    sum += Math.sqrt(index) / index
  return sum
}

function objects(): number {
  const items: { id: number; value: number }[] = []
  for (let index = 0; index < 200_000; index++)
    items.push({ id: index, value: index * 2 })
  return items.filter((item) => item.id % 3 === 0).map((item) => item.value)
    .length
}

function json(): number {
  const rows = Array.from({ length: 5_000 }, (_, id) => ({
    id,
    name: `row ${id}`,
    tags: ['a', 'b'],
  }))
  return (JSON.parse(JSON.stringify(rows)) as unknown[]).length
}

function vnodes(): number {
  let count = 0
  for (let index = 0; index < 20_000; index++) {
    count += h('Label', { key: index, text: 'x', class: ['a', 'b'] }).shapeFlag
  }
  return count
}

function staticCalls(): number {
  let last = 0
  for (let index = 0; index < 50_000; index++)
    last = Number(Time.get_ticks_usec())
  return last
}

function propertyWrites(node: Control): number {
  for (let index = 0; index < 50_000; index++) node.tooltip_text = 'x'
  return 50_000
}

/** Best of three runs of each loop, in milliseconds. */
export function runLoops(
  nowMs: () => number,
  node: Control,
): Record<string, number> {
  const best = (work: () => number): number => {
    let result = Infinity
    for (let run = 0; run < 3; run++) {
      const startedAt = nowMs()
      work()
      result = Math.min(result, nowMs() - startedAt)
    }
    return result
  }
  return {
    'integer loop, 5M': best(integerLoop),
    'float loop, 2M': best(floatLoop),
    'objects, 200k': best(objects),
    'JSON, 5k rows': best(json),
    'h(), 20k': best(vnodes),
    'Godot calls, 50k': best(staticCalls),
    'property writes, 50k': best(() => propertyWrites(node)),
  }
}
