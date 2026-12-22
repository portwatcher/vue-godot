import { Button, Callable, Dictionary, Node, StringName, Timer } from 'godot'

// The Callable constructors, as the runtime accepts them.
export function callables(node: Node, timer: Timer, button: Button): void {
  const named: Callable = new Callable(node, 'queue_free')
  new Callable(node, new StringName('queue_free'))
  new Callable(named)
  new Callable(() => 1)
  new Callable()
  timer.timeout.connect(new Callable(node, 'queue_free'))
  button.toggled.connect(new Callable(node, 'set_process'))
  new Dictionary(new Dictionary({ a: 1 }))

  // @ts-expect-error not a Godot object
  new Callable({}, 'queue_free')
  // @ts-expect-error null is not an object
  new Callable(null, 'queue_free')
  // @ts-expect-error a method name, not a function: use Callable.create()
  new Callable(node, () => 1)
  // @ts-expect-error no method name
  new Callable(node)
}
