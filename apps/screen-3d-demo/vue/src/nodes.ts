import type { Node } from 'godot'

/** A node and everything below it, level by level. */
export function* below(node: Node): Generator<Node> {
  const queue = [node]
  for (let item = queue.shift(); item; item = queue.shift()) {
    yield item
    for (let index = 0; index < item.get_child_count(); index++) queue.push(item.get_child(index))
  }
}
