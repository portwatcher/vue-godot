// Micro-benchmarks for generated classes (pinned tables) and classes that
// the runtime reflects from ClassDB. Also runs on builds without run-time
// reflection, where only the generated-class rows are measured.
import * as godot from 'godot'

const { ClassDB, Node, Time } = godot
const CALLS = 200_000
const OBJECTS = 2_000

function nowUs() {
  return Number(Time.get_ticks_usec())
}

function perOperationNs(operations, callback) {
  const started = nowUs()
  callback()
  return ((nowUs() - started) * 1000) / operations
}

function measureCalls(target, read) {
  let sink = 0
  const ns = perOperationNs(CALLS, () => {
    for (let index = 0; index < CALLS; index++) {
      sink += read(target) ? 1 : 0
    }
  })
  return sink >= 0 ? ns : ns
}

// Extra cost of the first object of a class over the second one: the
// class's one-time setup (reflection on first use, engine-side setup).
function firstTouchUs(create) {
  let started = nowUs()
  const first = create()
  const firstUs = nowUs() - started
  started = nowUs()
  const second = create()
  const secondUs = nowUs() - started
  first.free()
  second.free()
  return firstUs - secondUs
}

function measureObjects(create) {
  return (
    perOperationNs(OBJECTS, () => {
      for (let index = 0; index < OBJECTS; index++) {
        create().free()
      }
    }) / 1000
  )
}

export default class ExtensionBench extends Node {
  _ready() {
    const info = ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
    const result = {
      godot: Engine_version(),
      runtimeInitializationUs: Number(
        info.call('get_initialization_time_usec'),
      ),
    }
    const node = new Node()
    node.name = 'bench'
    result.generatedMethodCallNs = measureCalls(node, (target) =>
      target.get_name(),
    )
    result.generatedPropertyReadNs = measureCalls(node, (target) => target.name)
    result.generatedObjectUs = measureObjects(() => new Node())
    result.generatedFirstTouchUs = firstTouchUs(
      () => new godot.AnimationPlayer(),
    )
    node.free()

    if (typeof godot.FixtureActor === 'function') {
      result.reflectedFirstTouchUs = firstTouchUs(
        () => new godot.FixtureActorChild(),
      )
      const actor = new godot.FixtureActor()
      actor.label = 'bench'
      result.reflectedMethodCallNs = measureCalls(actor, (target) =>
        target.get_label(),
      )
      result.reflectedPropertyReadNs = measureCalls(
        actor,
        (target) => target.label,
      )
      result.reflectedObjectUs = measureObjects(() => new godot.FixtureActor())
      actor.free()
    } else {
      // A runtime without reflection reaches the class only through call().
      const actor = ClassDB.instantiate('FixtureActor')
      actor.call('set_label', 'bench')
      result.callFallbackNs = measureCalls(actor, (target) =>
        target.call('get_label'),
      )
      actor.free()
    }
    console.log(`[godot-js-runtime-bench] ${JSON.stringify(result)}`)
    this.get_tree().quit()
  }
}

function Engine_version() {
  const info = godot.Engine.get_version_info()
  return `${info.major}.${info.minor}.${info.patch}`
}
