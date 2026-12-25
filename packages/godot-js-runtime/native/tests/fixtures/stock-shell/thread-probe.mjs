import { Callable, Node } from 'godot'

export default class ThreadProbe extends Node {
  payload = Array.from({ length: 20 }, (_, index) => ({ index }))
  calls = 0

  touch() {
    this.calls += 1
    return this.calls
  }

  // Garbage for the main thread while other threads free things.
  work() {
    const items = []
    for (let index = 0; index < 200; index++) {
      items.push({ index, pair: [index, { index }] })
    }
    return items.length
  }

  make_callables(count) {
    return Array.from({ length: count }, (_, index) => {
      const data = { index }
      return Callable.create(() => data.index)
    })
  }
}
