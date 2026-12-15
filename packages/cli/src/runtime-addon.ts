import fs from 'node:fs'
import path from 'node:path'

/** Where the godot-js-runtime release ZIP puts the add-on. */
export const runtimeAddonDir = 'addons/godot_js_runtime'
export const runtimeAddonDescriptor = `${runtimeAddonDir}/godot_js_runtime.gdextension`

/**
 * The same add-on under its name before the rename (GodotJS 0.0.x). Godot
 * loads every add-on in a project, so both must never be installed together.
 */
export const legacyRuntimeAddonDir = 'addons/godotjs'
export const legacyRuntimeAddonDescriptor = `${legacyRuntimeAddonDir}/godotjs.gdextension`

const settingsSection = 'godot_js_runtime'
const legacySettingsSection = 'godotjs'
const legacyAddonPathPattern = /addons\/godotjs(?=[/*"])/g

export interface RuntimeAddonState {
  /** addons/godot_js_runtime is present. */
  installed: boolean
  /** addons/godotjs is present. */
  legacyInstalled: boolean
  /** project.godot has a [godotjs] settings section. */
  legacySettings: boolean
  /** .godot/extension_list.cfg names the old descriptor. */
  legacyExtensionList: boolean
  /** export_presets.cfg filters name addons/godotjs. */
  legacyExportPresets: boolean
}

function readOptional(filePath: string): string | undefined {
  return fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf-8')
    : undefined
}

function hasSection(source: string, section: string): boolean {
  return source.split(/\r?\n/).some((line) => line.trim() === `[${section}]`)
}

function mentionsLegacyAddon(source: string | undefined): boolean {
  return (
    source !== undefined &&
    new RegExp(legacyAddonPathPattern.source).test(source)
  )
}

export function runtimeAddonState(targetDir: string): RuntimeAddonState {
  const project = readOptional(path.join(targetDir, 'project.godot'))
  return {
    installed: fs.existsSync(path.join(targetDir, runtimeAddonDescriptor)),
    legacyInstalled: fs.existsSync(
      path.join(targetDir, legacyRuntimeAddonDescriptor),
    ),
    legacySettings:
      project !== undefined && hasSection(project, legacySettingsSection),
    legacyExtensionList: mentionsLegacyAddon(
      readOptional(path.join(targetDir, '.godot/extension_list.cfg')),
    ),
    legacyExportPresets: mentionsLegacyAddon(
      readOptional(path.join(targetDir, 'export_presets.cfg')),
    ),
  }
}

export function needsRuntimeMigration(state: RuntimeAddonState): boolean {
  return (
    state.legacyInstalled ||
    state.legacySettings ||
    state.legacyExtensionList ||
    state.legacyExportPresets
  )
}

interface Section {
  header: number
  end: number
}

function sectionRange(lines: string[], section: string): Section | undefined {
  const header = lines.findIndex((line) => line.trim() === `[${section}]`)
  if (header < 0) return undefined
  let end = header + 1
  while (end < lines.length && !/^\s*\[[^\]]+\]\s*$/.test(lines[end])) end++
  return { header, end }
}

function settingKey(line: string): string | undefined {
  const match = /^\s*([^=;\s][^=]*?)\s*=/.exec(line)
  return match?.[1]
}

/**
 * Renames the [godotjs] settings section of project.godot to
 * [godot_js_runtime]; keys that both sections have keep the new value.
 */
export function migrateRuntimeSettings(source: string): string {
  const lines = source.split('\n')
  const legacy = sectionRange(lines, legacySettingsSection)
  if (!legacy) return source
  const current = sectionRange(lines, settingsSection)
  if (!current) {
    lines[legacy.header] = `[${settingsSection}]`
    return lines.join('\n')
  }
  const currentKeys = new Set(
    lines
      .slice(current.header + 1, current.end)
      .map(settingKey)
      .filter((key): key is string => key !== undefined),
  )
  const moved = lines.slice(legacy.header + 1, legacy.end).filter((line) => {
    const key = settingKey(line)
    return key !== undefined && !currentKeys.has(key)
  })
  let insertAt = current.end
  while (insertAt > current.header + 1 && lines[insertAt - 1].trim() === '') {
    insertAt--
  }
  const withMoved = [
    ...lines.slice(0, insertAt),
    ...moved,
    ...lines.slice(insertAt),
  ]
  const legacyAfterInsert =
    legacy.header > insertAt
      ? { header: legacy.header + moved.length, end: legacy.end + moved.length }
      : legacy
  withMoved.splice(
    legacyAfterInsert.header,
    legacyAfterInsert.end - legacyAfterInsert.header,
  )
  return withMoved.join('\n')
}

/** Points .godot/extension_list.cfg at the new descriptor, once. */
export function migrateExtensionList(source: string): string {
  const seen = new Set<string>()
  const lines = source
    .split('\n')
    .map((line) =>
      line.trim() === `res://${legacyRuntimeAddonDescriptor}`
        ? `res://${runtimeAddonDescriptor}`
        : line,
    )
    .filter((line) => {
      const key = line.trim()
      if (key === '') return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return lines.join('\n')
}

/** Points export preset filters at addons/godot_js_runtime. */
export function migrateExportPresets(source: string): string {
  return source.replace(legacyAddonPathPattern, runtimeAddonDir)
}

/**
 * Moves the configuration of a project from GodotJS 0.0.x to
 * godot-js-runtime: settings keys, the extension list and export preset
 * filters. Changes nothing else and never touches add-on files. Returns one
 * line per changed file.
 */
export function migrateRuntimeConfiguration(targetDir: string): string[] {
  const changes: string[] = []
  const migrate = (
    relativePath: string,
    transform: (source: string) => string,
    description: string,
  ) => {
    const filePath = path.join(targetDir, relativePath)
    const source = readOptional(filePath)
    if (source === undefined) return
    const migrated = transform(source)
    if (migrated !== source) {
      fs.writeFileSync(filePath, migrated)
      changes.push(`${relativePath}: ${description}`)
    }
  }
  migrate(
    'project.godot',
    migrateRuntimeSettings,
    '[godotjs] settings renamed to [godot_js_runtime]',
  )
  migrate(
    '.godot/extension_list.cfg',
    migrateExtensionList,
    `${legacyRuntimeAddonDescriptor} replaced by ${runtimeAddonDescriptor}`,
  )
  migrate(
    'export_presets.cfg',
    migrateExportPresets,
    `${legacyRuntimeAddonDir} filters replaced by ${runtimeAddonDir}`,
  )
  return changes
}

/** Deletes addons/godotjs. Only call it when addons/godot_js_runtime exists. */
export function removeLegacyRuntimeAddon(targetDir: string): void {
  fs.rmSync(path.join(targetDir, legacyRuntimeAddonDir), {
    recursive: true,
    force: true,
  })
}
