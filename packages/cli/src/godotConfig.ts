// Reads and changes project.godot and export_presets.cfg as text, so that the
// rest of a file stays as the editor wrote it. Reads the .gdextension of an add-on.
import * as fs from 'node:fs'
import * as path from 'node:path'

/** One result of a platform's part of `vue-godot doctor`. */
export interface PlatformDoctorCheck {
  status: 'ok' | 'warning' | 'error'
  label: string
  details: string[]
}

export function readIfPresent(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
}

/** Matches source that opens the microphone as a browser does. */
export const MICROPHONE_STREAM = /\bgetUserMedia\s*\(\s*\{[^}]*\baudio\b/

/* ------------------------------------------------------------------ */
/*  .gdextension                                                      */
/* ------------------------------------------------------------------ */

export interface AddonLibraries {
  /** Every library that the .gdextension names, from the root of the project. */
  all: string[]
  /** The ones of them that are not in the `bin` folder of the add-on. */
  missing: string[]
  /** `macos`, `windows` and so on. */
  systems: string[]
}

/** The libraries of the add-on in `addonDir`, such as `addons/name`. Null without `addons/name/name.gdextension`. */
export function addonLibraries(targetDir: string, addonDir: string): AddonLibraries | null {
  const descriptor = path.join(targetDir, addonDir, `${path.basename(addonDir)}.gdextension`)
  if (!fs.existsSync(descriptor)) return null
  const entries = [...fs.readFileSync(descriptor, 'utf-8').matchAll(/^ *(\w+)[\w.]* *= *"res:\/\/([^"\n]+)"/gm)]
  const all = entries.map((match) => match[2])
  return {
    all,
    missing: all.filter((file) => !file.startsWith(`${addonDir}/bin/`) || !fs.existsSync(path.join(targetDir, ...file.split('/')))),
    systems: [...new Set(entries.map((match) => match[1]))],
  }
}

/* ------------------------------------------------------------------ */
/*  project.godot                                                     */
/* ------------------------------------------------------------------ */

/** Read project.godot into "section/key" → raw value. */
export function parseGodotProjectSettings(text: string): Map<string, string> {
  const settings = new Map<string, string>()
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      section = header[1]
      continue
    }
    const equals = line.indexOf('=')
    if (equals <= 0) continue
    const key = line.slice(0, equals).trim()
    settings.set(section ? `${section}/${key}` : key, line.slice(equals + 1).trim())
  }
  return settings
}

/** Set `key=value` in `[section]`, adding the section or key when missing. */
export function setGodotProjectSetting(text: string, section: string, key: string, value: string): string {
  const lines = text.split(/\r?\n/)
  let current = ''
  let sectionEnd = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      if (current === section) break
      current = header[1]
      continue
    }
    if (current !== section) continue
    if (line) sectionEnd = index
    const equals = line.indexOf('=')
    if (equals > 0 && line.slice(0, equals).trim() === key) {
      lines[index] = `${key}=${value}`
      return lines.join('\n')
    }
  }
  if (sectionEnd >= 0 || current === section) {
    const at = sectionEnd >= 0 ? sectionEnd + 1 : lines.findIndex((line) => line.trim() === `[${section}]`) + 2
    lines.splice(at, 0, `${key}=${value}`)
    return lines.join('\n')
  }
  const trimmed = text.replace(/\s*$/, '')
  return `${trimmed}\n\n[${section}]\n\n${key}=${value}\n`
}

/** The strings of a PackedStringArray("a", "b") value. */
export function parsePackedStrings(value: string | undefined): string[] {
  return [...(value ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
}

/* ------------------------------------------------------------------ */
/*  export_presets.cfg                                                */
/* ------------------------------------------------------------------ */

export function settingIs(settings: Map<string, string>, key: string, expected: string): boolean {
  return (settings.get(key) ?? '').replace(/^"|"$/g, '') === expected
}

export interface ExportPreset {
  /** N of [preset.N]. */
  index: number
  platform: string
  options: Map<string, string>
}

/** Whether the preset has a text for the option, not only spaces. */
export function hasOptionText(preset: ExportPreset, key: string): boolean {
  return (preset.options.get(key) ?? '').trim() !== ''
}

export function parseExportPresets(text: string): ExportPreset[] {
  const presets: ExportPreset[] = []
  let current: ExportPreset | null = null
  let inOptions = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const header = /^\[preset\.(\d+)(\.options)?\]$/.exec(line)
    if (header) {
      if (!header[2]) {
        current = { index: Number(header[1]), platform: '', options: new Map() }
        presets.push(current)
        inOptions = false
      } else {
        inOptions = true
      }
      continue
    }
    if (!current) continue
    const equals = line.indexOf('=')
    if (equals <= 0) continue
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim().replace(/^"|"$/g, '')
    if (!inOptions && key === 'platform') current.platform = value
    else if (inOptions) current.options.set(key, value)
  }
  return presets
}
