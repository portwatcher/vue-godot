import {
  AABB,
  Array as GodotArray,
  Basis,
  Callable,
  Color,
  Dictionary,
  JSON as GodotJSON,
  Node,
  Node2D,
  NodePath,
  Object as GodotObject,
  PackedByteArray,
  PackedColorArray,
  PackedFloat32Array,
  PackedFloat64Array,
  PackedInt32Array,
  PackedInt64Array,
  PackedStringArray,
  PackedVector2Array,
  PackedVector3Array,
  PackedVector4Array,
  Plane,
  Projection,
  Quaternion,
  Rect2,
  Rect2i,
  RID,
  StringName,
  Timer,
  Transform2D,
  Transform3D,
  UndoRedo,
  Variant,
  Vector2,
  Vector2i,
  Vector3,
  Vector3i,
  Vector4,
  Vector4i,
  abs as godotAbs,
  clampi,
  maxf,
  typeof as godotTypeof,
} from 'godot'

function assertVariant(condition, message) {
  if (!condition) {
    throw new Error(`Variant round-trip failed: ${message}`)
  }
}

const objectValue = new Node()
const signalOwner = new Timer()
let callbackCalls = 0
const callableValue = Callable.create(() => {
  callbackCalls += 1
  return 17
})
const arrayValue = new GodotArray([1, 'nested-array'])
const dictionaryValue = new Dictionary({ answer: 42 })

assertVariant(objectValue instanceof GodotObject, 'Object class export')
assertVariant(
  new Vector2(new Vector2i(7, 9)).x === 7,
  'same-arity Vector2 overload dispatch',
)
assertVariant(
  godotTypeof(new Quaternion(new Basis())) === Variant.Type.TYPE_QUATERNION,
  'same-arity Quaternion overload dispatch',
)

const cases = [
  ['NIL', null, Variant.Type.TYPE_NIL],
  ['BOOL', true, Variant.Type.TYPE_BOOL],
  ['INT', 42, Variant.Type.TYPE_INT],
  ['INT_BIGINT', 9007199254740993n, Variant.Type.TYPE_INT],
  ['FLOAT', 1.25, Variant.Type.TYPE_FLOAT],
  ['STRING', '日本語-🙂', Variant.Type.TYPE_STRING],
  ['VECTOR2', new Vector2(1, 2), Variant.Type.TYPE_VECTOR2],
  ['VECTOR2I', new Vector2i(1, 2), Variant.Type.TYPE_VECTOR2I],
  ['RECT2', new Rect2(1, 2, 3, 4), Variant.Type.TYPE_RECT2],
  ['RECT2I', new Rect2i(1, 2, 3, 4), Variant.Type.TYPE_RECT2I],
  ['VECTOR3', new Vector3(1, 2, 3), Variant.Type.TYPE_VECTOR3],
  ['VECTOR3I', new Vector3i(1, 2, 3), Variant.Type.TYPE_VECTOR3I],
  ['TRANSFORM2D', new Transform2D(), Variant.Type.TYPE_TRANSFORM2D],
  ['VECTOR4', new Vector4(1, 2, 3, 4), Variant.Type.TYPE_VECTOR4],
  ['VECTOR4I', new Vector4i(1, 2, 3, 4), Variant.Type.TYPE_VECTOR4I],
  ['PLANE', new Plane(1, 2, 3, 4), Variant.Type.TYPE_PLANE],
  ['QUATERNION', new Quaternion(0, 0, 0, 1), Variant.Type.TYPE_QUATERNION],
  ['AABB', new AABB(), Variant.Type.TYPE_AABB],
  ['BASIS', new Basis(), Variant.Type.TYPE_BASIS],
  ['TRANSFORM3D', new Transform3D(), Variant.Type.TYPE_TRANSFORM3D],
  ['PROJECTION', new Projection(), Variant.Type.TYPE_PROJECTION],
  ['COLOR', new Color(0.1, 0.2, 0.3, 1), Variant.Type.TYPE_COLOR],
  ['STRING_NAME', new StringName('名前'), Variant.Type.TYPE_STRING_NAME],
  ['NODE_PATH', new NodePath('/root/ノード'), Variant.Type.TYPE_NODE_PATH],
  ['RID', new RID(), Variant.Type.TYPE_RID],
  ['OBJECT', objectValue, Variant.Type.TYPE_OBJECT],
  ['CALLABLE', callableValue, Variant.Type.TYPE_CALLABLE],
  ['SIGNAL', signalOwner.timeout, Variant.Type.TYPE_SIGNAL],
  ['DICTIONARY', dictionaryValue, Variant.Type.TYPE_DICTIONARY],
  ['ARRAY', arrayValue, Variant.Type.TYPE_ARRAY],
  [
    'PACKED_BYTE_ARRAY',
    new PackedByteArray([0, 127, 255]),
    Variant.Type.TYPE_PACKED_BYTE_ARRAY,
  ],
  [
    'PACKED_INT32_ARRAY',
    new PackedInt32Array([-2147483648, 2147483647]),
    Variant.Type.TYPE_PACKED_INT32_ARRAY,
  ],
  [
    'PACKED_INT64_ARRAY',
    new PackedInt64Array([-9223372036854775808n, 9223372036854775807n]),
    Variant.Type.TYPE_PACKED_INT64_ARRAY,
  ],
  [
    'PACKED_FLOAT32_ARRAY',
    new PackedFloat32Array([1.25, -2.5]),
    Variant.Type.TYPE_PACKED_FLOAT32_ARRAY,
  ],
  [
    'PACKED_FLOAT64_ARRAY',
    new PackedFloat64Array([Math.PI, -Math.E]),
    Variant.Type.TYPE_PACKED_FLOAT64_ARRAY,
  ],
  [
    'PACKED_STRING_ARRAY',
    new PackedStringArray(['日本語', '🙂']),
    Variant.Type.TYPE_PACKED_STRING_ARRAY,
  ],
  [
    'PACKED_VECTOR2_ARRAY',
    new PackedVector2Array([new Vector2(1, 2)]),
    Variant.Type.TYPE_PACKED_VECTOR2_ARRAY,
  ],
  [
    'PACKED_VECTOR3_ARRAY',
    new PackedVector3Array([new Vector3(1, 2, 3)]),
    Variant.Type.TYPE_PACKED_VECTOR3_ARRAY,
  ],
  [
    'PACKED_COLOR_ARRAY',
    new PackedColorArray([new Color(1, 0.5, 0.25, 1)]),
    Variant.Type.TYPE_PACKED_COLOR_ARRAY,
  ],
  [
    'PACKED_VECTOR4_ARRAY',
    new PackedVector4Array([new Vector4(1, 2, 3, 4)]),
    Variant.Type.TYPE_PACKED_VECTOR4_ARRAY,
  ],
]

const observedTypes = new Set()
for (const [name, value, expectedType] of cases) {
  const transport = new GodotArray([value])
  const roundTripped = transport[0]
  const actualType = godotTypeof(roundTripped)
  assertVariant(
    actualType === expectedType,
    `${name} expected type ${String(expectedType)}, received ${String(actualType)}`,
  )
  observedTypes.add(actualType)
  if (
    expectedType === Variant.Type.TYPE_OBJECT ||
    expectedType === Variant.Type.TYPE_ARRAY ||
    expectedType === Variant.Type.TYPE_DICTIONARY
  ) {
    assertVariant(roundTripped === value, `${name} preserves wrapper identity`)
  }
  if (name === 'INT_BIGINT') {
    assertVariant(
      roundTripped === value,
      'unsafe 64-bit integer preserves bigint',
    )
  }
  if (name === 'STRING') {
    assertVariant(roundTripped === value, 'Unicode string preserves content')
  }
}

assertVariant(
  observedTypes.size === Variant.Type.TYPE_MAX,
  `covered ${String(observedTypes.size)} of ${String(Variant.Type.TYPE_MAX)} Variant types`,
)
assertVariant(
  new GodotArray([undefined])[0] === null,
  'undefined input converts to NIL/null output',
)

let nestedValue = '深い値'
for (let depth = 0; depth < 32; depth += 1) {
  nestedValue = new Dictionary({
    depth,
    nested: new GodotArray([nestedValue]),
  })
}
for (let depth = 31; depth >= 0; depth -= 1) {
  assertVariant(nestedValue.depth === depth, `nested depth ${String(depth)}`)
  nestedValue = nestedValue.nested[0]
}
assertVariant(nestedValue === '深い値', 'deep nested Unicode leaf')

callableValue.call()
assertVariant(
  callbackCalls === 1,
  'Callable remains invocable after round-trip',
)

// toPlain(): plain JavaScript data from nested Godot containers.
const plainSource = {
  name: 'pet',
  tags: ['a', 'b'],
  nested: { level: 2, list: [1, { deep: true }, null] },
}
const plainDictionary = new Dictionary(plainSource)
const plainCopy = plainDictionary.toPlain()
assertVariant(
  JSON.stringify(plainCopy) === JSON.stringify(plainSource),
  'Dictionary.toPlain() returns the plain data',
)
assertVariant(
  Array.isArray(plainCopy.tags) && Array.isArray(plainCopy.nested.list),
  'nested Godot arrays become JavaScript arrays',
)
assertVariant(
  Object.getPrototypeOf(plainCopy.nested) === Object.prototype,
  'nested Dictionary becomes a plain object',
)
const plainArray = new GodotArray([1, 'x', { k: [2, 3] }]).toPlain()
assertVariant(
  JSON.stringify(plainArray) === '[1,"x",{"k":[2,3]}]',
  'Array.toPlain() returns the plain data',
)
const mixed = new Dictionary()
mixed.set(new StringName('name'), new StringName('value'))
mixed.set('path', new NodePath('A/B'))
mixed.set(7, 'seven')
mixed.set('packed', new PackedInt32Array([4, 5]))
mixed.set('position', new Vector2(1, 2))
mixed.set('owner', signalOwner)
mixed.set('__proto__', 'data')
const mixedPlain = mixed.toPlain()
assertVariant(
  mixedPlain.name === 'value',
  'StringName key and value become strings',
)
assertVariant(mixedPlain.path === 'A/B', 'NodePath becomes a string')
assertVariant(
  mixedPlain['7'] === 'seven',
  'non-string keys use their string form',
)
assertVariant(
  JSON.stringify(mixedPlain.packed) === '[4,5]',
  'packed arrays become arrays',
)
assertVariant(
  mixedPlain.position instanceof Vector2 && mixedPlain.position.y === 2,
  'value types stay wrappers',
)
assertVariant(mixedPlain.owner === signalOwner, 'objects stay wrappers')
assertVariant(
  Object.getPrototypeOf(mixedPlain) === Object.prototype &&
    Object.prototype.hasOwnProperty.call(mixedPlain, '__proto__') &&
    Object.getOwnPropertyDescriptor(mixedPlain, '__proto__').value === 'data',
  'a "__proto__" key stays data',
)
assertVariant(
  JSON.stringify(GodotJSON.parse_string('{"a":[1,{"b":"c"}]}').toPlain()) ===
    '{"a":[1,{"b":"c"}]}',
  'parsed Godot JSON becomes plain data',
)
const selfContaining = new GodotArray()
selfContaining.append(selfContaining)
let cycleError = ''
try {
  selfContaining.toPlain()
} catch (error) {
  cycleError = String(error)
}
assertVariant(
  cycleError.includes('RangeError') &&
    cycleError.includes('maximum nesting depth'),
  'a container holding itself stops at the depth limit',
)
selfContaining.clear()

// Batch conversions between typed arrays and packed arrays (flat
// components for vectors and colors, one copy each way).
const listOf = (values) => Array.from(values).join(',')
const packedPoints = PackedVector2Array.fromTypedArray(
  new Float32Array([1, 2, 3.5, -4]),
)
assertVariant(
  packedPoints.size() === 2 &&
    packedPoints.get(1).x === 3.5 &&
    packedPoints.get(1).y === -4,
  'PackedVector2Array.fromTypedArray reads flat components',
)
assertVariant(
  packedPoints.toFloat32Array() instanceof Float32Array &&
    listOf(packedPoints.toFloat32Array()) === '1,2,3.5,-4',
  'PackedVector2Array.toFloat32Array returns flat components',
)
assertVariant(
  PackedVector2Array.fromTypedArray(new Float64Array([0.5, 1.5])).get(0).y ===
    1.5,
  'PackedVector2Array.fromTypedArray takes a Float64Array',
)
assertVariant(
  PackedVector3Array.fromTypedArray(new Float32Array([1, 2, 3, 4, 5, 6])).get(1)
    .z === 6 &&
    listOf(new PackedVector3Array([new Vector3(1, 2, 3)]).toFloat32Array()) ===
      '1,2,3',
  'PackedVector3Array batch conversions',
)
assertVariant(
  PackedVector4Array.fromTypedArray(new Float32Array([1, 2, 3, 4])).get(0).w ===
    4,
  'PackedVector4Array.fromTypedArray',
)
const batchColors = PackedColorArray.fromTypedArray(
  new Float32Array([1, 0.5, 0, 1]),
)
assertVariant(
  batchColors.get(0).g === 0.5 &&
    listOf(batchColors.toFloat32Array()) === '1,0.5,0,1',
  'PackedColorArray batch conversions',
)
assertVariant(
  listOf(
    PackedFloat32Array.fromTypedArray(
      new Float32Array([0.25, 2]),
    ).toTypedArray(),
  ) === '0.25,2' &&
    listOf(
      PackedFloat64Array.fromTypedArray(
        new Float64Array([0.1, 2]),
      ).toTypedArray(),
    ) === '0.1,2' &&
    listOf(
      PackedInt32Array.fromTypedArray(new Int32Array([-1, 7])).toTypedArray(),
    ) === '-1,7' &&
    PackedInt64Array.fromTypedArray(
      new BigInt64Array([9007199254740993n]),
    ).toTypedArray()[0] === 9007199254740993n &&
    listOf(
      PackedByteArray.fromTypedArray(new Uint8Array([0, 255])).toTypedArray(),
    ) === '0,255',
  'fromTypedArray of the scalar packed arrays',
)
assertVariant(
  listOf(
    PackedVector2Array.fromTypedArray(
      new Float32Array([9, 9, 1, 2, 3, 4]).subarray(2),
    ).toFloat32Array(),
  ) === '1,2,3,4',
  'fromTypedArray reads a view from its offset',
)
assertVariant(
  PackedVector2Array.fromTypedArray(new Float32Array(0)).size() === 0 &&
    new PackedVector2Array().toFloat32Array().length === 0 &&
    new PackedInt32Array().toTypedArray().length === 0 &&
    listOf(new PackedInt32Array([1, 2, 3]).toTypedArray()) === '1,2,3' &&
    listOf(new PackedFloat64Array([0.5]).toTypedArray()) === '0.5',
  'empty and filled toTypedArray copies',
)
const batchErrors = []
for (const attempt of [
  () => PackedVector2Array.fromTypedArray(new Float32Array(3)),
  () => PackedVector2Array.fromTypedArray([1, 2]),
  () => PackedInt32Array.fromTypedArray(new Float32Array(1)),
]) {
  try {
    attempt()
    batchErrors.push('none')
  } catch (error) {
    batchErrors.push(error.name)
  }
}
assertVariant(
  batchErrors.join() === 'RangeError,TypeError,TypeError',
  `fromTypedArray rejects bad input (${batchErrors.join()})`,
)
assertVariant(
  typeof PackedStringArray.fromTypedArray === 'undefined' &&
    typeof new PackedFloat64Array().toFloat32Array === 'undefined',
  'batch conversions only on numeric packed arrays',
)

// Value wrappers that cannot change stay frozen, also when they are a
// method result.
assertVariant(
  Object.isFrozen(new StringName('frozen')) &&
    Object.isFrozen(new NodePath('a/b')) &&
    Object.isFrozen(objectValue.get_name()),
  'StringName and NodePath wrappers are frozen',
)

// Method results through every return kind of the direct (ptrcall) path,
// and the Variant path for omitted default arguments.
const callParent = new Node()
const callChild = new Node2D()
callParent.add_child(callChild)
callChild.position = new Vector2(3, 4)
assertVariant(callParent.set_meta('k', 5) === null, 'void method returns null')
assertVariant(callParent.has_meta('k') === true, 'bool result')
assertVariant(callParent.get_child_count() === 1, 'int result')
assertVariant(signalOwner.get_wait_time() === 1, 'float result')
assertVariant(callParent.get_class() === 'Node', 'String result')
assertVariant(
  callChild.get_parent() === callParent && callParent.get_parent() === null,
  'object result keeps wrapper identity',
)
assertVariant(
  callParent.get_meta('k') === 5 && callParent.get_meta('missing', 'd') === 'd',
  'Variant result with and without the default argument',
)
assertVariant(callChild.get_position().y === 4, 'value-type result')
assertVariant(
  callParent.is_ancestor_of(callChild) && !callChild.is_ancestor_of(callParent),
  'object argument',
)
callParent.set_process_mode(Node.ProcessMode.PROCESS_MODE_DISABLED)
assertVariant(
  callParent.get_process_mode() === Node.ProcessMode.PROCESS_MODE_DISABLED,
  'enum argument and result',
)
assertVariant(
  maxf(1, 2.5) === 2.5 && clampi(5, 0, 3) === 3 && godotAbs(-3) === 3,
  'utility functions',
)
let argumentError = ''
try {
  callParent.has_meta(5)
} catch (error) {
  argumentError = `${error.name}: ${error.message}`
}
assertVariant(
  argumentError.startsWith('TypeError: ') &&
    argumentError.includes("has_meta argument 0 ('name') expected StringName"),
  `argument error (${argumentError})`,
)
let receiverError = ''
try {
  callParent.is_ancestor_of(dictionaryValue)
} catch (error) {
  receiverError = error.name
}
assertVariant(
  receiverError === 'TypeError',
  'object argument of the wrong kind',
)
// A later argument's conversion runs JavaScript (a getter of an object
// converted to a Dictionary) that frees an object argument resolved before.
const undoRedo = new UndoRedo()
const undoTarget = new Node()
undoRedo.create_action('freed argument')
let freedArgumentError = ''
try {
  undoRedo.add_do_property(undoTarget, 'name', {
    get value() {
      undoTarget.free()
      return 1
    },
  })
} catch (error) {
  freedArgumentError = `${error.name}: ${error.message}`
}
undoRedo.commit_action(false)
undoRedo.free()
assertVariant(
  freedArgumentError.startsWith('ReferenceError: ') &&
    freedArgumentError.includes('freed while the arguments were converted'),
  `object argument freed by a later argument (${freedArgumentError})`,
)
callParent.free()

signalOwner.free()
objectValue.free()

console.log(
  `[godot-js-runtime] PHASE3_VARIANT_MATRIX PASS ${String(observedTypes.size)} types`,
)
