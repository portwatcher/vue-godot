import {
  hasFeature,
  collectGarbage,
  quickJSVersion,
  runtimeFeatures,
  runtimeVersion,
} from 'godot-js'
import {
  callable as compatibilityCallable,
  impl as compatibilityImplementation,
  to_array_buffer as compatibilityArrayBuffer,
  version as compatibilityVersion,
} from 'godot-jsb'
import settings from './settings.json'
import { moduleMarker } from './module.mjs'
import './variant-roundtrip.mjs'
import {
  Array as GodotArray,
  AudioStreamGenerator,
  AudioStreamPlayer,
  Callable,
  ClassDB,
  Color,
  Dictionary,
  JSON,
  ItemList,
  Label,
  Node,
  OS,
  OptionButton,
  ProjectSettings,
  PackedByteArray,
  PackedInt64Array,
  Side,
  StringName,
  Timer,
  Variant,
  Vector2,
  is_instance_valid,
  instance_from_id,
  typeof as godotTypeof,
} from 'godot'

function assertBinding(condition, message) {
  if (!condition) {
    throw new Error(`Godot binding contract failed: ${message}`)
  }
}

// Nothing has used these classes yet, so this lookup makes their members.
assertBinding(
  typeof ItemList.prototype.add_item === 'function' &&
    ItemList.prototype.constructor === ItemList,
  'prototype of a class before its first use',
)
assertBinding(
  OptionButton.PRESET_FULL_RECT === undefined &&
    OptionButton.LayoutPreset.PRESET_FULL_RECT === 15 &&
    Object.getPrototypeOf(OptionButton.prototype.constructor).name === 'Button',
  'inherited statics of a class before its first use',
)

const label = new Label()
assertBinding(label instanceof Label, 'Label constructor identity')
assertBinding(label instanceof Node, 'Label inherits Node')
assertBinding(is_instance_valid(label), 'live-object validity utility')
const labelInstanceId = label.get_instance_id()
assertBinding(
  instance_from_id(labelInstanceId) === label,
  'instance ID lookup preserves wrapper identity',
)
label.text = 'こんにちは JavaScript'
assertBinding(
  label.text === 'こんにちは JavaScript',
  'Unicode property round-trip',
)
assertBinding(ClassDB.class_exists('Label'), 'ClassDB singleton method')
const dynamicLabel = ClassDB.instantiate('Label')
assertBinding(
  dynamicLabel instanceof Label,
  'ClassDB preserves runtime wrapper type',
)
dynamicLabel.set('text', 'dynamic property text')
assertBinding(
  dynamicLabel.get('text') === 'dynamic property text',
  'Object.set/get dynamic property round-trip',
)
dynamicLabel.get_minimum_size()

const vector = new Vector2(12.5, -4)
assertBinding(vector.x === 12.5 && vector.y === -4, 'Vector2 fields')
vector.y = 8.25
assertBinding(vector.y === 8.25, 'Vector2 mutable field')
assertBinding(vector[0] === 12.5 && vector[1] === 8.25, 'Vector2 indexed reads')
vector[1] = -6.5
assertBinding(vector.y === -6.5, 'Vector2 indexed write')
const color = new Color(0.25, 0.5, 0.75, 1)
assertBinding(color.a === 1, 'Color constructor and field')
const name = new StringName('runtime-名前')
assertBinding(String(name) === 'runtime-名前', 'StringName conversion')

const array = new GodotArray([1, 'two', vector])
assertBinding(array.size() === 3, 'nested Array construction')
assertBinding(array.get(2).x === 12.5, 'nested value wrapper conversion')
assertBinding(array[0] === 1, 'Array bracket read')
const arrayBufferBytes = new PackedByteArray(new Uint8Array([1, 2, 3]).buffer)
arrayBufferBytes.append_array(new Uint8Array([4, 5]).buffer)
assertBinding(
  arrayBufferBytes.size() === 5 && arrayBufferBytes[4] === 5,
  'ArrayBuffer converts to PackedByteArray arguments',
)
array[1] = 'updated'
assertBinding(array.get(1) === 'updated', 'Array bracket write')
assertBinding(
  Object.keys(array).join(',') === '0,1,2',
  'Array index enumeration',
)
const dictionary = new Dictionary({ answer: 42, nested: [1, 2, 3] })
assertBinding(
  dictionary.get('answer') === 42,
  'Dictionary construction and keyed read',
)
assertBinding(
  dictionary.get('nested').size() === 3,
  'nested Dictionary Array value',
)
assertBinding(dictionary.answer === 42, 'Dictionary property read')
dictionary.extra = 'value'
assertBinding(dictionary.get('extra') === 'value', 'Dictionary property write')
assertBinding(
  Object.keys(dictionary).includes('answer') &&
    Object.keys(dictionary).includes('extra'),
  'Dictionary key enumeration',
)

const identityArray = new GodotArray([dictionary])
assertBinding(identityArray[0] === dictionary, 'Dictionary wrapper identity')
const nestedIdentity = new GodotArray([array])
assertBinding(nestedIdentity[0] === array, 'Array wrapper identity')

const streamPlayer = new AudioStreamPlayer()
const stream = new AudioStreamGenerator()
streamPlayer.stream = stream
assertBinding(streamPlayer.stream === stream, 'RefCounted wrapper identity')
streamPlayer.free()

const bytes = new PackedByteArray(new Uint8Array([1, 2, 255]))
const bytesCopy = new Uint8Array(bytes.to_array_buffer())
const compatibilityBytesCopy = new Uint8Array(compatibilityArrayBuffer(bytes))
assertBinding(
  bytesCopy.length === 3 && bytesCopy[0] === 1 && bytesCopy[2] === 255,
  'PackedByteArray copy API',
)
assertBinding(
  compatibilityBytesCopy.length === 3 && compatibilityBytesCopy[2] === 255,
  'limited godot-jsb PackedByteArray compatibility',
)
assertBinding(bytes[2] === 255, 'packed array indexed read')
const wideIntegers = new PackedInt64Array([9007199254740993n])
assertBinding(
  wideIntegers.get(0) === 9007199254740993n,
  'unsafe 64-bit integer returns bigint',
)

let callbackCount = 0
const callable = Callable.create(() => {
  callbackCount += 1
})
assertBinding(callable.is_valid(), 'JavaScript Callable is valid')
callable.call()
assertBinding(callbackCount === 1, 'Callable crosses Godot callback boundary')
const compatibleCallable = compatibilityCallable(() => 42)
assertBinding(
  compatibleCallable.call() === 42,
  'limited godot-jsb Callable compatibility',
)
const namedNode = new Node()
const namedCallable = new Callable(namedNode, 'set_name')
assertBinding(
  namedCallable.is_standard() &&
    namedCallable.is_valid() &&
    namedCallable.get_object() === namedNode &&
    String(namedCallable.get_method()) === 'set_name',
  'Callable from an object and a method name',
)
namedCallable.call('FromCallable')
namedCallable.bind('Bound').call()
assertBinding(
  String(namedNode.name) === 'Bound',
  'Callable from an object and a method name calls the method',
)
assertBinding(
  !new Callable(namedNode, new StringName('no_such_method')).is_valid(),
  'Callable of a missing method is not valid, as in Godot',
)
namedNode.renamed.connect(new Callable(namedNode, 'queue_free'))
assertBinding(
  namedNode.renamed.is_connected(new Callable(namedNode, 'queue_free')),
  'Callables of the same object and method are equal',
)
namedNode.renamed.disconnect(new Callable(namedNode, 'queue_free'))
assertBinding(
  !namedNode.renamed.is_connected(new Callable(namedNode, 'queue_free')),
  'Signal disconnects an equal Callable',
)
const freedNode = new Node()
freedNode.free()
for (const [arguments_, expected] of [
  [[null, 'hide'], "argument 0 ('object') expected a Godot object"],
  [[undefined, 'hide'], "argument 0 ('object') expected a Godot object"],
  [[{}, 'hide'], "argument 0 ('object') expected a Godot object"],
  [[new Dictionary(), 'hide'], "argument 0 ('object') expected a Godot object"],
  [[freedNode, 'hide'], 'already been freed'],
  [[namedNode, ''], "argument 1 ('method') must not be empty"],
  [[namedNode, new StringName()], "argument 1 ('method') must not be empty"],
  [[namedNode, undefined], "argument 1 ('method') expected a method name"],
  [[namedNode, () => {}], 'use Callable.create(target, function)'],
  [[namedNode, 'hide', 1], 'no overload accepting 3 argument(s)'],
]) {
  let message = ''
  try {
    new Callable(...arguments_)
  } catch (error) {
    message = String(error)
  }
  assertBinding(
    message.startsWith('TypeError') && message.includes(expected),
    `Callable constructor error: ${expected}; received ${message}`,
  )
}
namedNode.free()
assertBinding(
  new Dictionary(new Dictionary({ answer: 42 })).get('answer') === 42,
  'Dictionary from a Dictionary',
)
const timer = new Timer()
timer.timeout.connect(callable)
assertBinding(timer.timeout.is_connected(callable), 'Signal retains Callable')
timer.timeout.disconnect(callable)
assertBinding(
  !timer.timeout.is_connected(callable),
  'Signal disconnect releases connection',
)
timer.timeout.as_promise().then((value) => {
  assertBinding(value === undefined, 'zero-argument Signal Promise value')
  console.log('[godot-js-runtime] PHASE5_SIGNAL_PROMISE PASS')
})
timer.timeout.emit()
const shutdownCallable = Callable.create(() => {})
ProjectSettings.settings_changed.connect(shutdownCallable)
assertBinding(
  ProjectSettings.settings_changed.is_connected(shutdownCallable),
  'Runtime tracks singleton signal connections for shutdown',
)
let callbackExceptionReached = false
const throwingCallable = Callable.create(() => {
  callbackExceptionReached = true
  throw new Error('PHASE3_EXPECTED_CALLBACK_EXCEPTION')
})
let callbackBoundaryError = ''
try {
  throwingCallable.call()
} catch (error) {
  callbackBoundaryError = String(error)
}
assertBinding(
  callbackExceptionReached,
  'JavaScript callback exception reached boundary',
)
assertBinding(
  callbackBoundaryError.includes('Callable.call') &&
    callbackBoundaryError.includes('failed'),
  'JavaScript callback exception becomes a structured Godot call error',
)

assertBinding(typeof OS.get_name() === 'string', 'OS singleton method')
assertBinding(
  JSON.stringify(new Dictionary({ static_call: true })).includes('static_call'),
  'static class method dispatch',
)
assertBinding(typeof Side.SIDE_LEFT === 'number', 'global enum export')
assertBinding(
  typeof Variant.Type.TYPE_VECTOR2 === 'number',
  'Variant enum namespace',
)
assertBinding(
  godotTypeof(vector) === Variant.Type.TYPE_VECTOR2,
  'utility dispatch',
)

let structuredCallError = ''
try {
  label.set_text(vector)
} catch (error) {
  structuredCallError = String(error)
}
assertBinding(
  structuredCallError.includes(
    "Label.set_text argument 0 ('text') expected String",
  ),
  'structured argument conversion error',
)

function stressBindingOwnership() {
  for (let index = 0; index < 2048; index += 1) {
    const node = new Node()
    node.name = `stress-${String(index)}`
    node.free()
  }
  for (let index = 0; index < 256; index += 1) {
    const resourcePlayer = new AudioStreamPlayer()
    const resource = new AudioStreamGenerator()
    resourcePlayer.stream = resource
    assertBinding(
      resourcePlayer.stream === resource,
      'stress resource identity',
    )

    const values = new GodotArray([index, `値-${String(index)}`])
    const valuesByName = new Dictionary({ index, values })
    assertBinding(
      valuesByName.values === values,
      'stress nested container identity',
    )

    const signalOwner = new Timer()
    const callback = Callable.create(() => index)
    signalOwner.timeout.connect(callback)
    assertBinding(
      signalOwner.timeout.is_connected(callback),
      'stress signal connect',
    )
    signalOwner.timeout.disconnect(callback)
    assertBinding(
      !signalOwner.timeout.is_connected(callback),
      'stress signal disconnect',
    )

    signalOwner.free()
    resourcePlayer.free()
  }
}

stressBindingOwnership()
collectGarbage()

timer.free()
dynamicLabel.free()
label.free()
assertBinding(!is_instance_valid(label), 'freed-object validity utility')
assertBinding(
  instance_from_id(labelInstanceId) === null,
  'freed instance ID lookup returns null',
)
let invalidObjectError = ''
try {
  label.get_class()
} catch (error) {
  invalidObjectError = String(error)
}
assertBinding(
  invalidObjectError.includes('freed Godot object'),
  'invalid-object guard',
)

console.log(
  '[godot-js-runtime] PHASE3_BINDING PASS classdb properties variants callable signals identity errors gc-stress',
)

const runtimeInfo = ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
const reportedRuntimeVersion = String(runtimeInfo.call('get_runtime_version'))
if (runtimeVersion() !== reportedRuntimeVersion) {
  throw new Error(
    `Runtime version mismatch: godot-js=${runtimeVersion()} extension=${reportedRuntimeVersion}`,
  )
}
if (
  compatibilityVersion !== runtimeVersion() ||
  compatibilityImplementation !== 'QuickJS-ng'
) {
  throw new Error('godot-jsb compatibility identity is incorrect')
}
if (quickJSVersion() !== '0.18.0') {
  throw new Error(`Unexpected QuickJS-ng version: ${quickJSVersion()}`)
}
if (!hasFeature('resource-modules') || !hasFeature('promise-jobs')) {
  throw new Error(`Missing runtime features: ${runtimeFeatures().join(',')}`)
}
if (settings.marker !== 'resource-json' || moduleMarker !== 'relative-esm') {
  throw new Error('Resource-backed ESM or JSON loading failed')
}

Promise.resolve().then(() => {
  console.log(
    `[godot-js-runtime] PHASE2_MODULE_PROMISE PASS ${moduleMarker} ${settings.marker}`,
  )
})

export default class BindingProbe extends Node {}
