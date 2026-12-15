import * as GodotClasses from 'godot'
import {
  Array as GodotArray,
  Callable,
  ClassDB,
  Dictionary,
  Engine,
  FileAccess,
  FixtureActor,
  FixtureActorChild,
  FixtureData,
  FixtureService,
  FixtureTool,
  Node,
  Vector2,
  is_instance_valid,
} from 'godot'

const OK = 0

function assertExtension(condition, message) {
  if (!condition) {
    throw new Error(`GodotJS extension class contract failed: ${message}`)
  }
}

function throwsWith(callback, errorType, fragment) {
  try {
    callback()
  } catch (error) {
    return (
      error instanceof errorType && String(error.message).includes(fragment)
    )
  }
  return false
}

function methodNames(className, wantStatic) {
  const names = []
  const methods = ClassDB.class_get_method_list(className, true)
  for (let index = 0; index < methods.size(); index++) {
    const method = methods[index]
    const flags = method.flags
    const isStatic = (flags & 32) !== 0
    const isVirtual = (flags & 8) !== 0
    if (isStatic === wantStatic && !isVirtual && !method.name.startsWith('_')) {
      names.push(method.name)
    }
  }
  return names
}

function verifyStaticsBeforeInstances() {
  assertExtension(
    typeof FixtureActor === 'function',
    'class export is a constructor',
  )
  assertExtension(FixtureActor.name === 'FixtureActor', 'constructor name')
  assertExtension(
    FixtureActor.describe(5) === 'fixture:5',
    'static method before any instance',
  )
  assertExtension(FixtureActor.MAX_LEVEL === 9, 'integer constant')
  assertExtension(FixtureActor.Mood.MOOD_HAPPY === 1, 'enum value')
  assertExtension(Object.isFrozen(FixtureActor.Mood), 'enum object is frozen')
  assertExtension(
    FixtureActorChild.describe(1) === 'fixture:1',
    'inherited static method',
  )
  assertExtension(FixtureActorChild.Mood.MOOD_ANGRY === 2, 'inherited enum')
  const made = FixtureData.make(4)
  assertExtension(
    made instanceof FixtureData && made.value === 4,
    'static factory returns a typed wrapper',
  )
}

function verifyInstances() {
  const actor = new FixtureActor()
  assertExtension(actor instanceof FixtureActor, 'instanceof own class')
  assertExtension(actor instanceof Node, 'instanceof generated ancestor')
  assertExtension(FixtureActor.is_instance(actor), 'is_instance')
  assertExtension(
    actor.get_class() === 'FixtureActor',
    'generated ancestor method',
  )
  assertExtension(actor.greet('JS') === 'Hello JS!', 'default argument')
  assertExtension(actor.greet('JS', '?') === 'Hello JS?', 'explicit argument')
  assertExtension(
    actor.add(1) === 11 && actor.add(1, 2) === 3,
    'integer default argument',
  )
  assertExtension(actor.sum_all(1, 2, 3) === 6, 'vararg method')
  assertExtension(
    throwsWith(
      () => actor.greet(),
      TypeError,
      'FixtureActor.greet expects 1..2',
    ),
    'arity error names the method',
  )
  assertExtension(
    throwsWith(() => actor.greet(5), TypeError, 'expected String'),
    'argument conversion error',
  )

  assertExtension(actor.label === 'actor', 'property read')
  actor.label = 'written'
  assertExtension(
    actor.label === 'written' && actor.get('label') === 'written',
    'property write',
  )
  actor.level = 20
  assertExtension(
    actor.level === FixtureActor.MAX_LEVEL,
    'property setter runs native code',
  )
  actor.mood = FixtureActor.Mood.MOOD_ANGRY
  assertExtension(actor.get_mood() === 2, 'enum property')
  assertExtension(
    throwsWith(
      () => {
        actor.ping_count = 4
      },
      TypeError,
      '',
    ),
    'read-only property rejects assignment',
  )
  actor.data = FixtureData.make(7)
  assertExtension(
    actor.data instanceof FixtureData && actor.data.value === 7,
    'object property',
  )
  assertExtension(actor.data === actor.data, 'object property wrapper identity')
  assertExtension(
    actor.mirror() === actor,
    'own-class return value keeps identity',
  )
  assertExtension(actor.is_same_actor(actor), 'own-class argument')
  const other = new Node()
  assertExtension(
    throwsWith(
      () => actor.is_same_actor(other),
      TypeError,
      'expected FixtureActor',
    ),
    'own-class argument type check',
  )
  other.free()

  const received = []
  actor.pinged.connect((message, count) => {
    received.push(`${message}:${count}`)
  })
  actor.ping('hi')
  actor.ping('again')
  assertExtension(
    received.join(',') === 'hi:1,again:2',
    'signal reaches a JavaScript callback',
  )

  const child = new FixtureActorChild()
  assertExtension(child instanceof FixtureActor, 'extension inheritance chain')
  assertExtension(
    child.child_only() === 'child' && child.greet('x') === 'Hello x!',
    'child and parent members',
  )
  const created = ClassDB.instantiate('FixtureActorChild')
  assertExtension(
    created instanceof FixtureActorChild,
    'object created by ClassDB gets its class prototype',
  )

  const data = new FixtureData()
  data.value = 3
  const copy = data.duplicate_data()
  assertExtension(
    copy !== data && copy.value === 3,
    'RefCounted extension class',
  )

  const tool = new FixtureTool()
  assertExtension(
    tool.tool_name() === 'fixture-b' && tool.twice(21) === 42,
    'second GDExtension',
  )

  for (const name of methodNames('FixtureActor', false)) {
    assertExtension(
      typeof actor[name] === 'function',
      `reflected method ${name}`,
    )
  }

  child.free()
  created.free()
  actor.free()
  assertExtension(!is_instance_valid(actor), 'freed object is invalid')
  assertExtension(
    throwsWith(() => actor.greet('x'), ReferenceError, 'freed Godot object'),
    'freed object access is a JavaScript error',
  )
  assertExtension(
    throwsWith(() => actor.label, ReferenceError, 'freed Godot object'),
    'freed object property access is a JavaScript error',
  )
}

function verifySingleton() {
  assertExtension(
    typeof FixtureService === 'object',
    'singleton export is an object',
  )
  assertExtension(
    Engine.get_singleton('FixtureService') === FixtureService,
    'singleton identity',
  )
  assertExtension(
    FixtureService.get_class() === 'FixtureService',
    'singleton class',
  )
  assertExtension(FixtureService.SERVICE_VERSION === 3, 'singleton constant')
  assertExtension(FixtureService.Channel.CHANNEL_SIDE === 1, 'singleton enum')
  assertExtension(
    FixtureService.get_channel_name(FixtureService.Channel.CHANNEL_SIDE) ===
      'side',
    'singleton enum argument',
  )
  let notified = ''
  const callback = Callable.create((text) => {
    notified = text
  })
  FixtureService.notified.connect(callback)
  assertExtension(FixtureService.notify('hello') === 5, 'singleton method')
  assertExtension(notified === 'hello', 'singleton signal')
  FixtureService.notified.disconnect(callback)
}

function verifyEngineApi() {
  // Every ClassDB method of a generated class exists on the JavaScript side,
  // including methods that the running engine adds to the pinned tables.
  const node = new Node()
  for (const name of methodNames('Node', false)) {
    assertExtension(typeof node[name] === 'function', `Node method ${name}`)
  }
  node.free()
  for (const name of methodNames('FileAccess', true)) {
    assertExtension(
      typeof FileAccess[name] === 'function',
      `FileAccess static ${name}`,
    )
  }
  // Class enums carry every value that the running engine registers.
  for (const [className, enumName] of [
    ['Node', 'ProcessMode'],
    ['Node', 'AutoTranslateMode'],
    ['Animation', 'InterpolationType'],
  ]) {
    const constructor = GodotClasses[className]
    const values = ClassDB.class_get_enum_constants(className, enumName, true)
    for (let index = 0; index < values.size(); index++) {
      const name = values[index]
      assertExtension(
        constructor[enumName][name] ===
          ClassDB.class_get_integer_constant(className, name),
        `${className}.${enumName}.${name}`,
      )
    }
  }
}

function verifyVueRawMarker(node) {
  const values = [
    node,
    new Vector2(1, 2),
    new Dictionary(),
    new GodotArray(),
    node.ready,
    FixtureService,
  ]
  for (const value of values) {
    assertExtension(
      value.__v_skip === true,
      `Vue raw marker on ${String(value)}`,
    )
    assertExtension(
      !Object.keys(value).includes('__v_skip'),
      'raw marker is not enumerable',
    )
  }
}

function verifyScriptInstance(pet) {
  assertExtension(
    pet instanceof FixtureActorChild,
    'script instance keeps the extension chain',
  )
  assertExtension(pet.generation() === 1, 'script method')
  assertExtension(
    pet.child_only() === 'child',
    'extension method on a script instance',
  )
  assertExtension(
    pet.label === 'scene-pet',
    'scene property on an extension class',
  )
  assertExtension(
    pet.describe_self() === 'js:native:scene-pet',
    'super call reaches the native method',
  )
  assertExtension(
    pet.call('describe_self') === 'js:native:scene-pet',
    'Godot dispatch reaches the override',
  )
}

function report(error) {
  console.error(
    `[godotjs] EXTENSION_SMOKE FAIL ${error}\n${error && error.stack}`,
  )
  return false
}

export default class ExtensionProbe extends Node {
  passed = false

  _ready() {
    try {
      verifyStaticsBeforeInstances()
      console.log('[godotjs] EXTENSION_STATICS PASS')
      verifyInstances()
      console.log('[godotjs] EXTENSION_CLASSES PASS')
      verifySingleton()
      console.log('[godotjs] EXTENSION_SINGLETON PASS')
      verifyEngineApi()
      console.log('[godotjs] ENGINE_NEWER_API PASS')
      const pet = this.get_parent().get_node('Pet')
      verifyVueRawMarker(pet)
      console.log('[godotjs] VUE_RAW_MARKER PASS')
      verifyScriptInstance(pet)
      console.log('[godotjs] EXTENSION_SCRIPT_EXTENDS PASS')
      this.passed = true
    } catch (error) {
      report(error)
    }
  }

  checks_passed() {
    return this.passed
  }

  // Runs in the JavaScript runtime that the reload started.
  verify_after_reload() {
    try {
      const pet = this.get_parent().get_node('Pet')
      assertExtension(
        pet instanceof FixtureActorChild,
        'extension chain after reload',
      )
      assertExtension(pet.generation() === 2, 'reloaded script method')
      assertExtension(
        pet.describe_self() === 'js2:native:scene-pet',
        'super call after reload',
      )
      assertExtension(
        FixtureActor.describe(2) === 'fixture:2',
        'static method after reload',
      )
      return true
    } catch (error) {
      return report(error)
    }
  }
}
