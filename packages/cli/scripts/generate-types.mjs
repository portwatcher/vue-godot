import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

function godotCommandArguments(args, platform = process.platform) {
  return platform === 'darwin'
    ? [...args, '-ApplePersistenceIgnoreState', 'YES']
    : [...args]
}

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
// The oldest Godot that godot-js-runtime supports, as in its deps.lock.json
// (not readable from the published CLI).
const minimumGodotVersion = '4.8'
const pinnedApiPath = path.join(
  packageRoot,
  '../godot-js-runtime/native/third_party/godot-cpp/gdextension',
  `extension_api-${minimumGodotVersion.replace('.', '-')}.json`,
)
const defaultOutputDirectory = path.join(packageRoot, 'templates/typings')
// The parts of the pinned API that the godot-js-runtime runtime cannot extend at run
// time (Variant built-ins, utility functions, global enums and constants).
// Declarations generated from a newer engine or a project dump use these
// sections, so they never promise members that the runtime lacks.
const runtimeSurfacePath = path.join(
  packageRoot,
  'templates/runtime-surface.json',
)
const generatorVersion = 2

const primitiveBuiltinTypes = new Map([
  ['Nil', 'null'],
  ['bool', 'boolean'],
  ['int', 'Integer'],
  ['float', 'number'],
  ['String', 'string'],
])
const integerNumberMetadata = new Set([
  'int8',
  'uint8',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'char16',
  'char32',
])
const reservedWords = new Set([
  'abstract',
  'any',
  'as',
  'asserts',
  'async',
  'await',
  'bigint',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'constructor',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'global',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'module',
  'namespace',
  'never',
  'new',
  'null',
  'number',
  'object',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'require',
  'return',
  'satisfies',
  'set',
  'static',
  'string',
  'super',
  'switch',
  'symbol',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'unique',
  'unknown',
  'using',
  'var',
  'void',
  'while',
  'with',
  'yield',
])
const packedTypedArrays = new Map([
  ['PackedByteArray', 'Uint8Array'],
  ['PackedInt32Array', 'Int32Array'],
  ['PackedInt64Array', 'BigInt64Array'],
  ['PackedFloat32Array', 'Float32Array'],
  ['PackedFloat64Array', 'Float64Array'],
])
// godot-js-runtime: PackedXArray.fromTypedArray(values) takes these typed
// arrays (flat components for vectors and colors), and toFloat32Array()
// returns the flat components of the float-based packed arrays.
const packedTypedArraySources = new Map([
  ['PackedByteArray', 'Uint8Array | Uint8ClampedArray | Int8Array'],
  ['PackedInt32Array', 'Int32Array'],
  ['PackedInt64Array', 'BigInt64Array'],
  ['PackedFloat32Array', 'Float32Array | Float64Array'],
  ['PackedFloat64Array', 'Float32Array | Float64Array'],
  ['PackedVector2Array', 'Float32Array | Float64Array'],
  ['PackedVector3Array', 'Float32Array | Float64Array'],
  ['PackedVector4Array', 'Float32Array | Float64Array'],
  ['PackedColorArray', 'Float32Array | Float64Array'],
])
const packedFloat32Components = new Set([
  'PackedFloat32Array',
  'PackedVector2Array',
  'PackedVector3Array',
  'PackedVector4Array',
  'PackedColorArray',
])
const packedInputElements = new Map([
  ['PackedByteArray', 'number'],
  ['PackedColorArray', 'Color'],
  ['PackedFloat32Array', 'number'],
  ['PackedFloat64Array', 'number'],
  ['PackedInt32Array', 'number'],
  ['PackedInt64Array', 'Integer'],
  ['PackedStringArray', 'string'],
  ['PackedVector2Array', 'Vector2'],
  ['PackedVector3Array', 'Vector3'],
  ['PackedVector4Array', 'Vector4'],
])
const opaquePointerTypes = new Set(['GDExtensionInitializationFunction'])

function fail(message) {
  throw new Error(`[generate-types] ${message}`)
}

function parseArguments(arguments_) {
  const options = {
    apiPath: pinnedApiPath,
    checkOnly: false,
    godotPath: undefined,
    projectPath: undefined,
    outputDirectory: defaultOutputDirectory,
  }
  for (let index = 0; index < arguments_.length; ++index) {
    const argument = arguments_[index]
    if (argument === '--check') {
      options.checkOnly = true
      continue
    }
    if (
      argument === '--api' ||
      argument === '--godot' ||
      argument === '--project' ||
      argument === '--out-dir'
    ) {
      const value = arguments_[++index]
      if (!value) fail(`${argument} requires a path`)
      if (argument === '--api') options.apiPath = path.resolve(value)
      if (argument === '--godot') options.godotPath = path.resolve(value)
      if (argument === '--project') options.projectPath = path.resolve(value)
      if (argument === '--out-dir')
        options.outputDirectory = path.resolve(value)
      continue
    }
    if (argument === '--help') {
      console.log(`Usage: node scripts/generate-types.mjs [options]

Options:
  --api <extension_api.json>  Generate from an existing stock API dump
  --godot <executable>        Ask stock Godot to dump its extension API
  --project <directory>       With --godot: dump inside this Godot project, so
                              the classes of its GDExtensions are included
  --out-dir <directory>       Output directory (default: typings)
  --check                     Fail if checked-in declarations are stale
`)
      process.exit(0)
    }
    fail(`unknown argument ${argument}`)
  }
  if (options.godotPath && options.apiPath !== pinnedApiPath) {
    fail('--api and --godot are mutually exclusive')
  }
  if (options.projectPath && !options.godotPath) {
    fail('--project requires --godot')
  }
  return options
}

function runGodot(godotPath, args, cwd, description) {
  const result = spawnSync(godotPath, godotCommandArguments(args), {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) fail(`could not run Godot: ${result.error.message}`)
  if (result.status !== 0) {
    fail(
      `${description} failed with exit code ${result.status}: ${result.stderr || result.stdout}`,
    )
  }
}

// Dumps the API that Godot sees inside a project: the engine's classes plus
// the classes of every GDExtension the project loads. Godot writes
// extension_api.json into the project directory; an existing file there is
// kept aside and restored.
function dumpProjectGodotApi(godotPath, projectPath) {
  if (!fs.existsSync(godotPath))
    fail(`Godot executable does not exist: ${godotPath}`)
  if (!fs.existsSync(path.join(projectPath, 'project.godot'))) {
    fail(`Godot project file does not exist: ${projectPath}`)
  }
  const apiPath = path.join(projectPath, 'extension_api.json')
  const backupPath = path.join(
    projectPath,
    `.extension_api.json.vue-godot-${process.pid}`,
  )
  const hadApi = fs.existsSync(apiPath)
  if (hadApi) fs.renameSync(apiPath, backupPath)
  try {
    if (!fs.existsSync(path.join(projectPath, '.godot/extension_list.cfg'))) {
      // Godot loads GDExtensions from the list that an editor import writes.
      runGodot(
        godotPath,
        ['--headless', '--path', projectPath, '--import'],
        projectPath,
        'Godot project import',
      )
    }
    runGodot(
      godotPath,
      ['--headless', '--path', projectPath, '--dump-extension-api'],
      projectPath,
      'Godot project API dump',
    )
    if (!fs.existsSync(apiPath)) {
      fail('Godot did not create extension_api.json in the project')
    }
    return fs.readFileSync(apiPath, 'utf-8')
  } finally {
    fs.rmSync(apiPath, { force: true })
    if (hadApi) fs.renameSync(backupPath, apiPath)
  }
}

function dumpStockGodotApi(godotPath) {
  if (!fs.existsSync(godotPath))
    fail(`Godot executable does not exist: ${godotPath}`)
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-typegen-'),
  )
  try {
    const result = spawnSync(
      godotPath,
      godotCommandArguments(['--headless', '--dump-extension-api']),
      {
        cwd: temporaryDirectory,
        encoding: 'utf-8',
        maxBuffer: 16 * 1024 * 1024,
      },
    )
    if (result.error) fail(`could not run stock Godot: ${result.error.message}`)
    if (result.status !== 0) {
      fail(
        `stock Godot API dump failed with exit code ${result.status}: ${result.stderr || result.stdout}`,
      )
    }
    const apiPath = path.join(temporaryDirectory, 'extension_api.json')
    if (!fs.existsSync(apiPath)) {
      fail('stock Godot did not create extension_api.json')
    }
    return fs.readFileSync(apiPath, 'utf-8')
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

function readApiSource(options) {
  if (options.godotPath && options.projectPath) {
    return dumpProjectGodotApi(options.godotPath, options.projectPath)
  }
  if (options.godotPath) return dumpStockGodotApi(options.godotPath)
  if (!fs.existsSync(options.apiPath)) {
    fail(`extension API does not exist: ${options.apiPath}`)
  }
  return fs.readFileSync(options.apiPath, 'utf-8')
}

function sha256(contents) {
  return crypto.createHash('sha256').update(contents).digest('hex')
}

function compareNames(left, right) {
  return left.name.localeCompare(right.name, 'en')
}

function sorted(values) {
  return [...(values ?? [])].sort(compareNames)
}

function identifier(value) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)
}

function memberName(value) {
  return identifier(value) && !reservedWords.has(value)
    ? value
    : JSON.stringify(value)
}

function argumentName(value, index, usedNames) {
  let name =
    identifier(value) && !reservedWords.has(value)
      ? value
      : `${value.replace(/[^A-Za-z0-9_$]/g, '_') || 'argument'}_`
  if (!/^[A-Za-z_$]/.test(name)) name = `argument_${index}`
  while (usedNames.has(name)) name += '_'
  usedNames.add(name)
  return name
}

function enumType(value) {
  return value.replace(/^(?:enum|bitfield)::/, '')
}

function typedArrayElement(value) {
  const encoded = value.slice('typedarray::'.length)
  const decoded = encoded.includes(':')
    ? encoded.slice(encoded.lastIndexOf(':') + 1)
    : encoded
  return decoded || 'GodotVariant'
}

function typedDictionaryEntries(value) {
  const encoded = value.slice('typeddictionary::'.length)
  const separator = encoded.indexOf(';')
  if (separator < 0) return ['GodotVariant', 'GodotVariant']
  return [
    encoded.slice(0, separator) || 'GodotVariant',
    encoded.slice(separator + 1) || 'GodotVariant',
  ]
}

function unionType(value, context) {
  const members = value
    .split(',')
    .filter((member) => member && !member.startsWith('-'))
    .map((member) => godotType(member, undefined, context))
  return members.length > 0 ? [...new Set(members)].join(' | ') : 'GodotVariant'
}

function pointerType(value) {
  const normalized = value.replace(/^const\s+/, '').trim()
  const base = normalized.replace(/\*+$/, '').trim()
  const pointerDepth = normalized.length - normalized.replace(/\*+$/, '').length
  const primitivePointers = new Map([
    ['uint8_t', 'Uint8Array'],
    ['int32_t', 'Int32Array'],
    ['float', 'Float32Array'],
  ])
  if (pointerDepth === 1 && primitivePointers.has(base)) {
    return `${primitivePointers.get(base)} | NativePointer<${godotType(base)}>`
  }
  if (base === 'void' || pointerDepth > 1 || opaquePointerTypes.has(base)) {
    return 'NativePointer'
  }
  return `NativePointer<${godotType(base)}>`
}

function godotType(value, metadata, context = {}) {
  if (!value) return 'void'
  if (value.includes(',')) return unionType(value, context)
  if (value.startsWith('enum::') || value.startsWith('bitfield::')) {
    return enumType(value)
  }
  if (value.startsWith('typedarray::')) {
    const element = typedArrayElement(value)
    return `Array<${godotType(element)}>`
  }
  if (value.startsWith('typeddictionary::')) {
    const [key, entry] = typedDictionaryEntries(value)
    return `Dictionary<${godotType(key)}, ${godotType(entry)}>`
  }
  if (value.includes('*')) return pointerType(value)
  if (value === 'Variant') {
    if (context.owner === 'Array' && context.arrayElement)
      return context.arrayElement
    return 'GodotVariant'
  }
  if (value === 'Array')
    return `Array<${context.arrayElement ?? 'GodotVariant'}>`
  if (value === 'Dictionary') return 'Dictionary'
  if (value === 'bool') return 'boolean'
  if (value === 'float' || value === 'double' || value === 'real_t')
    return 'number'
  if (value === 'int') {
    return integerNumberMetadata.has(metadata) ? 'number' : 'Integer'
  }
  if (/^(?:u?int(?:8|16|32)_t|char(?:16|32)_t)$/.test(value)) return 'number'
  if (/^(?:u?int64_t|ObjectID)$/.test(value)) return 'Integer'
  if (value === 'String') return 'string'
  if (value === 'void') return 'void'
  return value.replaceAll('::', '.')
}

function methodReturnType(method, context) {
  return godotType(
    method.return_value?.type ?? method.return_type,
    method.return_value?.meta,
    context,
  )
}

function godotArgumentType(value, metadata, context) {
  const type = godotType(value, metadata, context)
  if (value === 'StringName' || value === 'NodePath') return `${type} | string`
  if (packedInputElements.has(value)) return `${value}Input`
  if (value === 'Array') {
    return `${type} | readonly ${context.arrayElement ?? 'GodotVariant'}[]`
  }
  if (value.startsWith('typedarray::')) {
    return `${type} | readonly ${godotType(typedArrayElement(value))}[]`
  }
  if (value === 'Dictionary') {
    return `${type} | Readonly<Record<string, GodotVariant>>`
  }
  if (value === 'Callable') {
    return `${type} | ((...args: GodotVariant[]) => GodotVariant)`
  }
  return type
}

function renderArguments(arguments_, isVararg, context) {
  const values = arguments_ ?? []
  const usedNames = new Set()
  const rendered = values.map((argument, index) => {
    const name = argumentName(
      argument.name || `argument_${index}`,
      index,
      usedNames,
    )
    const optional = Object.hasOwn(argument, 'default_value') ? '?' : ''
    return `${name}${optional}: ${godotArgumentType(argument.type, argument.meta, context)}`
  })
  if (isVararg) {
    let restName = 'args'
    while (usedNames.has(restName)) restName += '_'
    rendered.push(`...${restName}: GodotVariant[]`)
  }
  return rendered.join(', ')
}

function renderMethod(method, options = {}) {
  const context = options.context ?? {}
  const staticPrefix = options.isStatic ? 'static ' : ''
  const name = memberName(method.name)
  const arguments_ = renderArguments(
    method.arguments,
    method.is_vararg,
    context,
  )
  const returnType = methodReturnType(method, context)
  return `    ${staticPrefix}${name}(${arguments_}): ${returnType}`
}

function renderEnum(value, indent = '  ') {
  if (value.typeOnly) {
    // A global enum that the running engine has and the godot-js-runtime runtime
    // does not export: usable as a type, not as a value.
    return `${indent}export type ${value.name} = Integer`
  }
  const lines = [`${indent}export enum ${value.name} {`]
  for (const member of [...(value.values ?? [])].sort(
    (left, right) => left.value - right.value || compareNames(left, right),
  )) {
    lines.push(`${indent}  ${memberName(member.name)} = ${member.value},`)
  }
  lines.push(`${indent}}`)
  return lines.join('\n')
}

function renderNamespace(owner, enums) {
  if (!enums || enums.length === 0) return ''
  const lines = [`  export namespace ${owner} {`]
  for (const value of sorted(enums)) {
    lines.push(renderEnum(value, '    '))
  }
  lines.push('  }')
  return lines.join('\n')
}

function documentationUrl(name, version) {
  const slug = name.replaceAll('_', '').toLowerCase()
  return `https://docs.godotengine.org/en/${version}/classes/class_${slug}.html`
}

function builtinGenerics(name) {
  if (name === 'Array') return '<Element = GodotVariant>'
  if (name === 'Dictionary') return '<Key = GodotVariant, Value = GodotVariant>'
  if (name === 'Callable') {
    return '<Arguments extends readonly unknown[] = readonly GodotVariant[], Result = GodotVariant>'
  }
  if (name === 'Signal') {
    return '<Arguments extends readonly unknown[] = readonly GodotVariant[]>'
  }
  return ''
}

function builtinContext(name) {
  return name === 'Array'
    ? { owner: name, arrayElement: 'Element' }
    : { owner: name }
}

function renderBuiltin(value, docsVersion) {
  const context = builtinContext(value.name)
  const lines = [
    '  /**',
    `   * Godot ${value.name} value type.`,
    `   * @see ${documentationUrl(value.name, docsVersion)}`,
    '   */',
    `  export class ${value.name}${builtinGenerics(value.name)} {`,
  ]
  for (const constructor of value.constructors ?? []) {
    lines.push(
      `    constructor(${renderArguments(constructor.arguments, false, context)})`,
    )
  }
  lines.push(
    `    static is_instance(value: unknown): value is ${value.name}${
      value.name === 'Array'
        ? '<GodotVariant>'
        : value.name === 'Dictionary'
          ? '<GodotVariant, GodotVariant>'
          : value.name === 'Callable'
            ? '<readonly GodotVariant[], GodotVariant>'
            : value.name === 'Signal'
              ? '<readonly GodotVariant[]>'
              : ''
    }`,
  )
  if (value.indexing_return_type && value.name !== 'Dictionary') {
    lines.push(
      `    [index: number]: ${godotType(value.indexing_return_type, undefined, context)}`,
    )
  }
  for (const member of sorted(value.members)) {
    lines.push(
      `    ${memberName(member.name)}: ${godotType(member.type, member.meta, context)}`,
    )
  }
  for (const method of sorted(value.methods)) {
    if (value.name === 'Callable' && method.name === 'create') continue
    lines.push(
      renderMethod(method, { context, isStatic: Boolean(method.is_static) }),
    )
  }
  if (value.name === 'Callable') {
    lines.push(
      '    static create<Arguments extends readonly unknown[], Result>(',
      '      callback: (...args: Arguments) => Result,',
      '    ): Callable<Arguments, Result>',
      '    static create<Arguments extends readonly unknown[], Result>(',
      '      target: Object | GodotVariant,',
      '      callback: (...args: Arguments) => Result,',
      '    ): Callable<Arguments, Result>',
      '    call(...args: Arguments): Result',
    )
  }
  if (value.name === 'Signal') {
    lines.push(
      '    connect(callable: Callable<Arguments, GodotVariant>, flags?: Integer): Error',
      '    disconnect(callable: Callable<Arguments, GodotVariant>): void',
      '    emit(...args: Arguments): void',
      '    as_promise(): Promise<Arguments extends readonly [] ? void : Arguments[0]>',
    )
  }
  if (value.name === 'Dictionary') {
    lines.push(
      '    get(key: Key, defaultValue?: Value): Value',
      '    get_or_add(key: Key, defaultValue?: Value): Value',
      '    set(key: Key, value: Value): boolean',
      '    keys(): Array<Key>',
      '    values(): Array<Value>',
    )
  }
  if (value.name === 'Array' || value.name === 'Dictionary') {
    // godot-js-runtime adds toPlain() to the Array and Dictionary wrappers.
    lines.push(
      '    /** Plain JavaScript data, deeply: arrays and objects; StringName and NodePath become strings; value types and objects stay wrappers. */',
      value.name === 'Array'
        ? '    toPlain(): unknown[]'
        : '    toPlain(): Record<string, unknown>',
    )
  }
  if (packedTypedArrays.has(value.name)) {
    lines.push(`    toTypedArray(): ${packedTypedArrays.get(value.name)}`)
  } else if (value.name.startsWith('Packed')) {
    lines.push('    toTypedArray(): GodotVariant[]')
  }
  if (value.name === 'PackedByteArray')
    lines.push('    to_array_buffer(): ArrayBuffer')
  if (packedTypedArraySources.has(value.name)) {
    lines.push(
      '    /** A packed array from a typed array in one copy; vectors and colors take flat components ([x0, y0, x1, y1, ...]). */',
      `    static fromTypedArray(values: ${packedTypedArraySources.get(value.name)}): ${value.name}`,
    )
  }
  if (packedFloat32Components.has(value.name)) {
    lines.push(
      '    /** The flat components as a Float32Array ([x0, y0, x1, y1, ...]), in one copy. */',
      '    toFloat32Array(): Float32Array',
    )
  }
  for (const constant of sorted(value.constants)) {
    lines.push(
      `    static readonly ${memberName(constant.name)}: ${
        constant.type ? godotType(constant.type) : 'Integer'
      }`,
    )
  }
  lines.push('  }')
  const namespace = renderNamespace(value.name, value.enums)
  if (namespace) lines.push(namespace)
  return lines.join('\n')
}

function renderClass(value, singletonNames, docsVersion) {
  const singleton = singletonNames.has(value.name)
  const classPrefix =
    !value.is_instantiable || singleton ? 'abstract class' : 'class'
  const inheritance = value.inherits ? ` extends ${value.inherits}` : ''
  const lines = [
    '  /**',
    `   * Godot ${value.name}${singleton ? ' singleton' : ' class'}.`,
    `   * @see ${documentationUrl(value.name, docsVersion)}`,
    '   */',
    `  export ${classPrefix} ${value.name}${inheritance} {`,
  ]
  if (value.is_instantiable && !singleton) lines.push('    constructor()')
  if (!singleton) {
    lines.push(`    static is_instance(value: unknown): value is ${value.name}`)
  }
  for (const property of sorted(value.properties)) {
    const readonlyPrefix = property.setter ? '' : 'readonly '
    const propertyName = memberName(property.name)
    const outputType = godotType(property.type)
    const inputType = godotArgumentType(property.type, undefined, {})
    if (property.setter && outputType !== inputType) {
      lines.push(
        `    get ${propertyName}(): ${outputType}`,
        `    set ${propertyName}(value: ${inputType})`,
      )
    } else {
      lines.push(`    ${readonlyPrefix}${propertyName}: ${outputType}`)
    }
    if (singleton) {
      lines.push(`    static ${readonlyPrefix}${propertyName}: ${outputType}`)
    }
  }
  for (const signal of sorted(value.signals)) {
    const signalArguments = (signal.arguments ?? [])
      .map((argument) => godotType(argument.type, argument.meta))
      .join(', ')
    const signalType = `Signal<readonly [${signalArguments}]>`
    lines.push(`    readonly ${memberName(signal.name)}: ${signalType}`)
    if (singleton)
      lines.push(
        `    static readonly ${memberName(signal.name)}: ${signalType}`,
      )
  }
  for (const method of sorted(value.methods)) {
    lines.push(renderMethod(method, { isStatic: Boolean(method.is_static) }))
    if (singleton && !method.is_static) {
      lines.push(renderMethod(method, { isStatic: true }))
    }
  }
  if (value.name === 'Object') {
    // Godot's Object.free() is not a ClassDB method, so the API dump lacks
    // it; godot-js-runtime defines it on every object wrapper.
    lines.push(
      '    /** Destroys the object now. Throws a `TypeError` for `RefCounted` objects, which Godot frees by reference count. */',
      '    free(): void',
    )
  }
  for (const constant of sorted(value.constants)) {
    lines.push(`    static readonly ${memberName(constant.name)}: Integer`)
  }
  lines.push('  }')
  const namespace = renderNamespace(value.name, value.enums)
  if (namespace) lines.push(namespace)
  return lines.join('\n')
}

function renderGlobalEnums(enums) {
  const direct = []
  const nested = new Map()
  for (const value of sorted(enums)) {
    const separator = value.name.indexOf('.')
    if (separator < 0) {
      direct.push(value)
      continue
    }
    const owner = value.name.slice(0, separator)
    const enumName = value.name.slice(separator + 1)
    const members = nested.get(owner) ?? []
    members.push({ ...value, name: enumName })
    nested.set(owner, members)
  }
  const lines = direct.map((value) => renderEnum(value))
  for (const owner of [...nested.keys()].sort()) {
    lines.push(renderNamespace(owner, nested.get(owner)))
  }
  return lines.join('\n')
}

function renderNativeStructures(values) {
  return sorted(values)
    .map(
      (value) =>
        `  /** Opaque public GDExtension native structure (${value.format}). */\n  export interface ${value.name} {\n    readonly __godotNativeStructure: ${JSON.stringify(value.name)}\n  }`,
    )
    .join('\n')
}

function renderUtilityFunction(value) {
  const arguments_ = renderArguments(value.arguments, value.is_vararg, {})
  const returnType = methodReturnType(value, {})
  if (identifier(value.name) && !reservedWords.has(value.name)) {
    return `  export function ${value.name}(${arguments_}): ${returnType}`
  }
  const localName = `__godot_${value.name.replace(/[^A-Za-z0-9_$]/g, '_')}`
  return `  const ${localName}: (${arguments_}) => ${returnType}\n  export { ${localName} as ${value.name} }`
}

function renderGodotDeclaration(api, apiHash) {
  const docsVersion = `${api.header.version_major}.${api.header.version_minor}`
  const singletonNames = new Set(
    (api.singletons ?? []).map((value) => value.name),
  )
  const builtins = sorted(api.builtin_classes)
  const lines = [
    '// Generated by scripts/generate-types.mjs. Do not edit.',
    `// ${api.header.version_full_name}; extension_api.json sha256 ${apiHash}.`,
    `// API documentation links target the Godot ${docsVersion} class reference.`,
    '',
    "declare module 'godot' {",
    '  export type Integer = number | bigint',
    '  export type GodotVariant = unknown',
    '  export interface NativePointer<Value = unknown> {',
    '    readonly __godotNativePointer?: Value',
    '  }',
    '  export interface GodotPrimitiveConstructor<Value> {',
    '    (value?: GodotVariant): Value',
    '    new (value?: GodotVariant): Value',
    '    is_instance(value: unknown): value is Value',
    '  }',
    '',
  ]
  for (const [name, element] of [...packedInputElements].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const inputs = [name]
    const typedArray = packedTypedArrays.get(name)
    if (typedArray) inputs.push(typedArray)
    inputs.push(`readonly ${element}[]`)
    if (name === 'PackedByteArray') inputs.push('ArrayBuffer')
    lines.push(`  export type ${name}Input = ${inputs.join(' | ')}`)
  }
  lines.push('')
  for (const value of builtins.filter(
    (builtin) => !primitiveBuiltinTypes.has(builtin.name),
  )) {
    lines.push(renderBuiltin(value, docsVersion), '')
  }
  lines.push(renderNativeStructures(api.native_structures), '')
  lines.push(renderGlobalEnums(api.global_enums), '')
  for (const value of sorted(api.classes)) {
    lines.push(renderClass(value, singletonNames, docsVersion), '')
  }
  for (const value of sorted(api.utility_functions)) {
    lines.push(renderUtilityFunction(value))
  }
  for (const value of sorted(api.global_constants)) {
    lines.push(
      `  export const ${memberName(value.name)}: ${godotType(value.type)}`,
    )
  }
  lines.push('}', '')
  return lines.join('\n')
}

function renderGodotJsDeclaration(api, apiHash) {
  return `// Generated by scripts/generate-types.mjs. Do not edit.
// ${api.header.version_full_name}; extension_api.json sha256 ${apiHash}.

declare module 'godot-js' {
  export type RuntimeFeature =
    | 'commonjs'
    | 'esm'
    | 'godot-binding'
    | 'godot-variant-bridge'
    | 'json-modules'
    | 'promise-jobs'
    | 'quickjs-ng'
    | 'resource-modules'
    | 'source-maps'

  export type GodotScriptClass<Instance extends object = object> = abstract new (
    ...args: never[]
  ) => Instance

  export interface ScriptPropertyMetadata {
    readonly type: string
    readonly default?: unknown
    readonly hint?: Readonly<Record<string, unknown>>
  }

  export interface ScriptSignalArgument {
    readonly name: string
    readonly type: string
  }

  export interface ScriptMetadata {
    readonly properties?: Readonly<Record<string, ScriptPropertyMetadata>>
    readonly signals?: Readonly<Record<string, readonly ScriptSignalArgument[]>>
    readonly tool?: boolean
    readonly rpc?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  }

  export type DefinedScript<ScriptClass extends GodotScriptClass> = ScriptClass & {
    readonly [key: symbol]: Readonly<ScriptMetadata>
  }

  export function runtimeVersion(): string
  export function quickJSVersion(): string
  export function runtimeFeatures(): RuntimeFeature[]
  export function hasFeature(feature: RuntimeFeature | string): boolean
  export function collectGarbage(): void
  export function defineScript<ScriptClass extends GodotScriptClass>(
    scriptClass: ScriptClass,
    metadata: ScriptMetadata,
  ): DefinedScript<ScriptClass>
  export function getScriptMetadata(
    value: unknown,
  ): Readonly<ScriptMetadata> | undefined
}
`
}

function renderGodotJsbDeclaration(api, apiHash) {
  return `// Generated by scripts/generate-types.mjs. Do not edit.
// ${api.header.version_full_name}; extension_api.json sha256 ${apiHash}.
// Compatibility is intentionally limited to the migration surface below.

declare module 'godot-jsb' {
  import type { Callable, GodotVariant, Object, PackedByteArray } from 'godot'

  /** @deprecated Prefer Callable.create(). */
  export function callable<Arguments extends readonly unknown[], Result>(
    callback: (...args: Arguments) => Result,
  ): Callable<Arguments, Result>
  /** @deprecated Prefer Callable.create(). */
  export function callable<Arguments extends readonly unknown[], Result>(
    target: Object | GodotVariant,
    callback: (...args: Arguments) => Result,
  ): Callable<Arguments, Result>
  /** @deprecated Prefer PackedByteArray.to_array_buffer(). */
  export function to_array_buffer(packed: PackedByteArray): ArrayBuffer
  export const version: string
  export const impl: 'QuickJS-ng'
}
`
}

function renderIndexDeclaration() {
  return `// Generated by scripts/generate-types.mjs. Do not edit.
/// <reference path="./godot.d.ts" />
/// <reference path="./godot-js.d.ts" />
/// <reference path="./godot-jsb.d.ts" />
`
}

function writeOrCheck(filePath, contents, checkOnly) {
  const relativePath = path.relative(packageRoot, filePath)
  if (checkOnly) {
    if (!fs.existsSync(filePath)) {
      fail(`${relativePath} is missing; run npm run gen:types`)
    }
    if (!Buffer.from(fs.readFileSync(filePath)).equals(Buffer.from(contents))) {
      fail(`${relativePath} is stale; run npm run gen:types`)
    }
    return
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, contents)
}

const runtimeSurfaceSections = [
  'builtin_classes',
  'utility_functions',
  'global_enums',
  'global_constants',
]

function runtimeSurfaceOf(api) {
  return {
    schemaVersion: 1,
    godotVersion: `${api.header.version_major}.${api.header.version_minor}.${api.header.version_patch}`,
    ...Object.fromEntries(
      runtimeSurfaceSections.map((section) => [section, api[section] ?? []]),
    ),
  }
}

// Replaces the sections of `api` that the runtime takes from its pinned
// tables. Global enums that only the newer engine has stay as type names.
function withRuntimeSurface(api, surface) {
  const pinnedEnums = new Set(surface.global_enums.map((value) => value.name))
  return {
    ...api,
    builtin_classes: surface.builtin_classes,
    utility_functions: surface.utility_functions,
    global_constants: surface.global_constants,
    global_enums: [
      ...surface.global_enums,
      ...(api.global_enums ?? [])
        .filter((value) => !pinnedEnums.has(value.name))
        .map((value) => ({ ...value, typeOnly: true })),
    ],
  }
}

function extensionClassNames(api) {
  return api.classes
    .filter(
      (value) =>
        value.api_type === 'extension' || value.api_type === 'editor_extension',
    )
    .map((value) => value.name)
    .sort((left, right) => left.localeCompare(right, 'en'))
}

const options = parseArguments(process.argv.slice(2))
const apiSource = readApiSource(options)
const apiHash = sha256(apiSource)
let api
try {
  api = JSON.parse(apiSource)
} catch (error) {
  fail(`extension API is not valid JSON: ${error.message}`)
}
if (
  !api.header ||
  !Array.isArray(api.classes) ||
  !Array.isArray(api.builtin_classes)
) {
  fail('extension API is missing required stock Godot sections')
}
const [minimumMajor, minimumMinor] = minimumGodotVersion.split('.').map(Number)
if (
  api.header.version_major < minimumMajor ||
  (api.header.version_major === minimumMajor &&
    api.header.version_minor < minimumMinor)
) {
  fail(
    `Godot ${api.header.version_major}.${api.header.version_minor} is below the ${minimumGodotVersion} minimum`,
  )
}

const generatesPinnedTemplates =
  !options.godotPath &&
  options.apiPath === pinnedApiPath &&
  options.outputDirectory === defaultOutputDirectory
let runtimeSurfaceSource
if (generatesPinnedTemplates) {
  runtimeSurfaceSource = `${JSON.stringify(runtimeSurfaceOf(api))}\n`
  writeOrCheck(runtimeSurfacePath, runtimeSurfaceSource, options.checkOnly)
} else {
  if (!fs.existsSync(runtimeSurfacePath)) {
    fail(`runtime surface is missing: ${runtimeSurfacePath}`)
  }
  runtimeSurfaceSource = fs.readFileSync(runtimeSurfacePath, 'utf-8')
}
api = withRuntimeSurface(api, JSON.parse(runtimeSurfaceSource))
const extensionClasses = extensionClassNames(api)

const generatedFiles = new Map([
  ['godot.d.ts', renderGodotDeclaration(api, apiHash)],
  ['godot-js.d.ts', renderGodotJsDeclaration(api, apiHash)],
  ['godot-jsb.d.ts', renderGodotJsbDeclaration(api, apiHash)],
  ['index.d.ts', renderIndexDeclaration()],
])
const manifest = {
  schemaVersion: 1,
  generatorVersion,
  godotVersion: `${api.header.version_major}.${api.header.version_minor}.${api.header.version_patch}`,
  apiSha256: apiHash,
  runtimeSurfaceSha256: sha256(runtimeSurfaceSource),
  extensionClasses,
  counts: {
    builtins: api.builtin_classes.length,
    classes: api.classes.length,
    globalEnums: api.global_enums.length,
    nativeStructures: api.native_structures.length,
    singletons: api.singletons.length,
    utilityFunctions: api.utility_functions.length,
  },
  files: Object.fromEntries(
    [...generatedFiles].map(([name, contents]) => [name, sha256(contents)]),
  ),
}
generatedFiles.set('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)

for (const [name, contents] of generatedFiles) {
  writeOrCheck(
    path.join(options.outputDirectory, name),
    contents,
    options.checkOnly,
  )
}

console.log(
  `[generate-types] ${options.checkOnly ? 'verified' : 'generated'} ${api.classes.length} classes (${extensionClasses.length} from GDExtensions), ${api.builtin_classes.length} built-ins, ${api.singletons.length} singletons, and ${api.utility_functions.length} utilities from Godot ${manifest.godotVersion} (${apiHash.slice(0, 12)})`,
)
