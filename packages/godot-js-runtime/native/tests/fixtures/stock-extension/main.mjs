import * as GodotClasses from 'godot'
import {
  Array as GodotArray,
  BoxMesh,
  CanvasItemMaterial,
  Callable,
  ClassDB,
  CurveXYZTexture,
  Dictionary,
  Engine,
  FileAccess,
  FixtureActor,
  FixtureActorChild,
  FixtureData,
  FixtureMaterial,
  FixtureService,
  FixtureTool,
  GradientTexture1D,
  MeshInstance3D,
  Node,
  ParticleProcessMaterial,
  PhysicsRayQueryParameters3D,
  RID,
  StandardMaterial3D,
  SystemFont,
  Vector2,
  is_instance_valid,
} from 'godot'

const OK = 0

function assertExtension(condition, message) {
  if (!condition) {
    throw new Error(`godot-js-runtime extension class contract failed: ${message}`)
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

// Nothing has used this class yet, so this lookup makes its members.
assertExtension(
  Object.hasOwn(FixtureData.prototype, 'constructor') &&
    Object.getOwnPropertyNames(FixtureData.prototype).length > 1,
  'prototype of a reflected class before its first use',
)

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

// Every enum (with every value), constant and static method of the
// generated classes is on the class export, as in GodotJS 0.0.1. On a newer
// engine, Godot may move members to new base classes (StreamPeerTCP.Status
// moved to StreamPeerSocket). The expected surface comes from the pinned
// extension_api.json (generated-surface.json, written by the smoke). A value
// is either the pinned one or the running engine's (enums gain members, so
// *_MAX values grow). Runs before anything else touches these classes.
// The first lookup on a singleton whose class is filled lazily answers a
// missing member with undefined (it used to free the lazy prototype while
// QuickJS still walked it). Runs before anything else touches singletons.
function verifySingletonFirstLookup() {
  const names = Engine.get_singleton_list()
  for (let index = 0; index < names.size(); index++) {
    const singleton = GodotClasses[names[index]]
    if (singleton !== undefined && singleton !== null) {
      assertExtension(
        singleton.godot_js_runtime_missing_member === undefined,
        `missing member of singleton ${names[index]}`,
      )
    }
  }
  return names.size()
}

function verifyGeneratedSurface() {
  const surface = JSON.parse(
    FileAccess.get_file_as_string('res://generated-surface.json'),
  )
  const matches = (className, name, actual, pinned) =>
    Number(actual) === pinned ||
    (ClassDB.class_has_integer_constant(className, name) &&
      Number(actual) ===
        Number(ClassDB.class_get_integer_constant(className, name)))
  const missing = []
  const counts = { enums: 0, values: 0, constants: 0, statics: 0 }
  for (const entry of surface) {
    const target = GodotClasses[entry.name]
    if (target === undefined || target === null) {
      missing.push(`${entry.name} (export)`)
      continue
    }
    for (const [enumName, values] of entry.enums) {
      counts.enums++
      const enumObject = target[enumName]
      if (typeof enumObject !== 'object' || enumObject === null) {
        missing.push(`${entry.name}.${enumName}`)
        continue
      }
      for (const [valueName, value] of values) {
        counts.values++
        if (!matches(entry.name, valueName, enumObject[valueName], value)) {
          missing.push(`${entry.name}.${enumName}.${valueName}`)
        }
      }
    }
    for (const [constantName, value] of entry.constants) {
      counts.constants++
      if (!matches(entry.name, constantName, target[constantName], value)) {
        missing.push(`${entry.name}.${constantName}`)
      }
    }
    for (const methodName of entry.statics) {
      counts.statics++
      if (typeof target[methodName] !== 'function') {
        missing.push(`${entry.name}.${methodName}()`)
      }
    }
  }
  assertExtension(
    missing.length === 0,
    `generated static surface misses ${missing.length}: ${missing.slice(0, 20).join(', ')}`,
  )
  return `classes=${surface.length} enums=${counts.enums} values=${counts.values} constants=${counts.constants} statics=${counts.statics}`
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

// Object-typed properties check the type that Godot's setter takes. Godot's
// API spells some of them as inspector hints ("BaseMaterial3D,ShaderMaterial"
// for a Material setter, "typedarray::24/17:Font" for an Array[Font]).
function verifyObjectTypes() {
  const fixtureMaterial = new FixtureMaterial()
  assertExtension(
    fixtureMaterial.material_tag() === 'fixture-b-material',
    'Material subclass of another extension',
  )
  const mesh = new MeshInstance3D()
  const actor = new FixtureActor()
  const stranger = new Node()
  try {
    // Generated property with a hint-list type.
    mesh.material_override = new StandardMaterial3D()
    assertExtension(
      mesh.material_override instanceof StandardMaterial3D,
      'engine subclass in a hint-list property',
    )
    mesh.material_override = fixtureMaterial
    assertExtension(
      mesh.material_override instanceof FixtureMaterial &&
        mesh.material_override.material_tag() === 'fixture-b-material',
      'extension subclass in an engine property',
    )
    mesh.material_override = new CanvasItemMaterial()
    assertExtension(
      mesh.material_override instanceof CanvasItemMaterial,
      'setter type, not the inspector list',
    )
    mesh.material_override = null
    assertExtension(mesh.material_override === null, 'null object property')
    assertExtension(
      throwsWith(
        () => {
          mesh.material_override = stranger
        },
        TypeError,
        'GeometryInstance3D.material_override expected Material',
      ),
      'object of another class is refused',
    )
    // Generated method arguments.
    mesh.set_material_override(fixtureMaterial)
    mesh.mesh = new BoxMesh()
    mesh.set_surface_override_material(0, fixtureMaterial)
    assertExtension(
      mesh.get_surface_override_material(0) instanceof FixtureMaterial,
      'extension subclass as a generated method argument',
    )
    // Exclusions in a hint list only filter the inspector.
    const process = new ParticleProcessMaterial()
    process.orbit_velocity_curve = new CurveXYZTexture()
    process.orbit_velocity_curve = new GradientTexture1D()
    assertExtension(
      process.orbit_velocity_curve instanceof GradientTexture1D,
      'hint list with a common ancestor',
    )

    // Reflected property of fixture_a with the same hint-list shape.
    actor.skin = new StandardMaterial3D()
    assertExtension(
      actor.skin instanceof StandardMaterial3D,
      'engine subclass in a reflected property',
    )
    actor.skin = fixtureMaterial
    assertExtension(
      actor.skin instanceof FixtureMaterial,
      'extension subclass in a reflected property',
    )
    actor.skin = null
    assertExtension(actor.skin === null, 'null reflected object property')
    assertExtension(
      throwsWith(
        () => {
          actor.skin = stranger
        },
        TypeError,
        'FixtureActor.skin expected Material',
      ),
      'reflected object property refuses another class',
    )
    // Reflected method argument (Ref<Material>).
    actor.set_skin(fixtureMaterial)
    assertExtension(
      actor.get_skin() instanceof FixtureMaterial,
      'extension subclass as a reflected method argument',
    )

    // Typed arrays take Godot arrays as well as JavaScript arrays.
    const font = new SystemFont()
    font.fallbacks = [new SystemFont()]
    const otherFont = new SystemFont()
    otherFont.fallbacks = font.fallbacks
    assertExtension(otherFont.fallbacks.size() === 1, 'typed array hint')
    const query = new PhysicsRayQueryParameters3D()
    query.exclude = [new RID()]
    const otherQuery = new PhysicsRayQueryParameters3D()
    otherQuery.exclude = query.exclude
    otherQuery.set_exclude(query.get_exclude())
    assertExtension(otherQuery.exclude.size() === 1, 'typed array of RID')
    actor.layers = [new GradientTexture1D()]
    const otherActor = new FixtureActor()
    try {
      otherActor.layers = actor.layers
      assertExtension(
        otherActor.layers.size() === 1 &&
          otherActor.layers[0] instanceof GradientTexture1D,
        'reflected typed array hint',
      )
    } finally {
      otherActor.free()
    }
  } finally {
    stranger.free()
    actor.free()
    mesh.free()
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
    `[godot-js-runtime] EXTENSION_SMOKE FAIL ${error}\n${error && error.stack}`,
  )
  return false
}

export default class ExtensionProbe extends Node {
  passed = false

  _ready() {
    try {
      const singletons = verifySingletonFirstLookup()
      const surface = verifyGeneratedSurface()
      console.log(
        `[godot-js-runtime] GENERATED_SURFACE PASS ${surface} singletons=${singletons}`,
      )
      verifyStaticsBeforeInstances()
      console.log('[godot-js-runtime] EXTENSION_STATICS PASS')
      verifyInstances()
      console.log('[godot-js-runtime] EXTENSION_CLASSES PASS')
      verifySingleton()
      console.log('[godot-js-runtime] EXTENSION_SINGLETON PASS')
      verifyEngineApi()
      console.log('[godot-js-runtime] ENGINE_NEWER_API PASS')
      verifyObjectTypes()
      console.log('[godot-js-runtime] EXTENSION_OBJECT_TYPES PASS')
      const pet = this.get_parent().get_node('Pet')
      verifyVueRawMarker(pet)
      console.log('[godot-js-runtime] VUE_RAW_MARKER PASS')
      verifyScriptInstance(pet)
      console.log('[godot-js-runtime] EXTENSION_SCRIPT_EXTENDS PASS')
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
