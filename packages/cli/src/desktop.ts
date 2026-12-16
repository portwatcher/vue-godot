import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Component tags registered by `@vue-godot/desktop/vue`.
 *
 * Keep aligned with packages/desktop/src/tags.ts (the CLI runs in plain Node
 * without package dependencies; test/desktop-cli-alignment.test.mjs checks
 * both lists).
 */
export const DESKTOP_COMPONENT_TAGS = [
  'desktopwindow',
  'trayicon',
  'traymenuitem',
  'traymenucheckbox',
  'traymenuseparator',
  'traysubmenu',
] as const

/** Project settings that `integrate --desktop` writes. */
export const DESKTOP_PROJECT_SETTINGS: ReadonlyArray<readonly [string, string, string]> = [
  ['display', 'window/per_pixel_transparency/allowed', 'true'],
  ['display', 'window/subwindows/embed_subwindows', 'false'],
  ['vue_godot_desktop', 'macos/launch_in_background', 'false'],
  ['vue_godot_desktop', 'macos/activation_policy', '"regular"'],
]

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

/* ------------------------------------------------------------------ */
/*  integrate --desktop                                               */
/* ------------------------------------------------------------------ */

/** Add the desktop component tags to a generated Vite config's isCustomElement. */
export function addDesktopTagsToViteConfig(source: string): string {
  if (source.includes('desktopTags')) return source
  const declaration = `\n// Tags provided by @vue-godot/desktop/vue: components, not Godot classes.\nconst desktopTags = ${JSON.stringify(DESKTOP_COMPONENT_TAGS)}\n`
  let patched: string
  if (source.includes('!htmlTags.includes(tag.toLowerCase()),')) {
    patched = source.replace(
      '!htmlTags.includes(tag.toLowerCase()),',
      '!htmlTags.includes(tag.toLowerCase()) &&\n            !desktopTags.includes(tag.toLowerCase()),',
    )
  } else if (source.includes('isCustomElement: (tag) => tag[0] === tag[0].toUpperCase(),')) {
    patched = source.replace(
      'isCustomElement: (tag) => tag[0] === tag[0].toUpperCase(),',
      'isCustomElement: (tag) =>\n            tag[0] === tag[0].toUpperCase() &&\n            !desktopTags.includes(tag.toLowerCase()),',
    )
  } else {
    throw new Error('Cannot find isCustomElement in the Vite config: add the @vue-godot/desktop tags by hand.')
  }
  return patched.replace("import { defineConfig } from 'vite'\n", `import { defineConfig } from 'vite'\n${declaration}`)
}

/** Register the desktop plugin and call installDesktop() in a generated main.ts. */
export function addDesktopToMainTs(source: string): string {
  if (source.includes('@vue-godot/desktop')) return source
  if (!source.includes('const app = createApp(App)\n')) {
    throw new Error('Cannot find createApp(App) in main.ts: add installDesktop() and desktopPlugin by hand.')
  }
  return source
    .replace(
      "import { createApp } from '@vue-godot/runtime-tscn'\n",
      "import { installDesktop } from '@vue-godot/desktop'\nimport { desktopPlugin } from '@vue-godot/desktop/vue'\nimport { createApp } from '@vue-godot/runtime-tscn'\n",
    )
    .replace(
      'const app = createApp(App)\n',
      'installDesktop()\n    const app = createApp(App)\n    app.use(desktopPlugin)\n',
    )
}

export function applyDesktopIntegration(projectDir: string, vueDir: string, cwd: string): void {
  const viteConfigPath = path.join(vueDir, 'vite.config.ts')
  fs.writeFileSync(viteConfigPath, addDesktopTagsToViteConfig(fs.readFileSync(viteConfigPath, 'utf-8')))
  console.log(`  updated ${path.relative(cwd, viteConfigPath)} (desktop components)`)
  const mainTsPath = path.join(vueDir, 'src', 'main.ts')
  fs.writeFileSync(mainTsPath, addDesktopToMainTs(fs.readFileSync(mainTsPath, 'utf-8')))
  console.log(`  updated ${path.relative(cwd, mainTsPath)} (installDesktop, desktopPlugin)`)
  const projectPath = path.join(projectDir, 'project.godot')
  if (fs.existsSync(projectPath)) {
    let text = fs.readFileSync(projectPath, 'utf-8')
    const existing = parseGodotProjectSettings(text)
    for (const [section, key, value] of DESKTOP_PROJECT_SETTINGS) {
      // Keep the app's own choice for the vue_godot_desktop options.
      if (section === 'vue_godot_desktop' && existing.has(`${section}/${key}`)) continue
      text = setGodotProjectSetting(text, section, key, value)
    }
    fs.writeFileSync(projectPath, text)
    console.log(`  updated ${path.relative(cwd, projectPath)} (desktop window settings)`)
  }
}

/* ------------------------------------------------------------------ */
/*  doctor                                                            */
/* ------------------------------------------------------------------ */

export interface DesktopDoctorCheck {
  status: 'ok' | 'warning' | 'error'
  label: string
  details: string[]
}

function settingIs(settings: Map<string, string>, key: string, expected: string): boolean {
  return (settings.get(key) ?? '').replace(/^"|"$/g, '') === expected
}

interface ExportPreset {
  platform: string
  options: Map<string, string>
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
        current = { platform: '', options: new Map() }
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

/**
 * Desktop checks: project settings for transparent and separate windows, the
 * Windows renderer, the native add-on, the Vite tags, and the macOS export
 * keys (microphone usage text, LSUIElement).
 */
export function diagnoseDesktopProject(targetDir: string, source: string, usesDesktopPackage: boolean): DesktopDoctorCheck[] {
  if (!usesDesktopPackage) return []
  const checks: DesktopDoctorCheck[] = []
  const projectPath = path.join(targetDir, 'project.godot')
  const settings = fs.existsSync(projectPath)
    ? parseGodotProjectSettings(fs.readFileSync(projectPath, 'utf-8'))
    : new Map<string, string>()
  const usesTransparency = /\btransparent\b/.test(source)
  const usesExtraWindows = /<DesktopWindow(?![^>]*\bmain\b)|openDesktopWindow\s*\(/.test(source)
  const usesMicrophone = /requestMicrophonePermission|getMicrophonePermission|name:\s*['"]microphone['"]/.test(source)
  const accessoryAtLaunch =
    settingIs(settings, 'vue_godot_desktop/macos/activation_policy', 'accessory') ||
    settingIs(settings, 'vue_godot_desktop/macos/launch_in_background', 'true')

  const problems: string[] = []
  if (usesTransparency && !settingIs(settings, 'display/window/per_pixel_transparency/allowed', 'true')) {
    problems.push('Transparent windows need display/window/per_pixel_transparency/allowed=true.')
  }
  if (usesExtraWindows && !settingIs(settings, 'display/window/subwindows/embed_subwindows', 'false')) {
    problems.push('Separate OS windows need display/window/subwindows/embed_subwindows=false.')
  }
  checks.push(
    problems.length > 0
      ? { status: 'error', label: 'Desktop window settings are incomplete', details: [...problems, 'Run `vue-godot integrate --desktop` or set them in Project Settings.'] }
      : { status: 'ok', label: 'Desktop window settings match the used features', details: [] },
  )

  const addon = path.join(targetDir, 'addons/vuegodot_desktop/vuegodot_desktop.gdextension')
  checks.push(
    fs.existsSync(addon)
      ? { status: 'ok', label: 'vuegodot_desktop add-on present', details: [] }
      : {
          status: 'warning',
          label: 'vuegodot_desktop add-on not found',
          details: [
            'macOS features (all Spaces, accessory mode, real hide, login item, hotkeys, Keychain, microphone permission) report missing-plugin without addons/vuegodot_desktop.',
          ],
        },
  )

  const viteConfig = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']
    .map((name) => path.join(targetDir, 'vue', name))
    .find((file) => fs.existsSync(file))
  if (/<(DesktopWindow|TrayIcon)\b/.test(source) && viteConfig) {
    const text = fs.readFileSync(viteConfig, 'utf-8')
    checks.push(
      /desktopTags|desktopwindow|DESKTOP_COMPONENT_TAGS/.test(text)
        ? { status: 'ok', label: 'Vite config resolves the desktop components', details: [] }
        : {
            status: 'error',
            label: 'Vite config treats <DesktopWindow>/<TrayIcon> as Godot classes',
            details: ['Exclude DESKTOP_COMPONENT_TAGS (@vue-godot/desktop/tags) from isCustomElement.'],
          },
    )
  }

  const presetsPath = path.join(targetDir, 'export_presets.cfg')
  const presets = fs.existsSync(presetsPath) ? parseExportPresets(fs.readFileSync(presetsPath, 'utf-8')) : []
  const windowsPresets = presets.filter((preset) => preset.platform === 'Windows Desktop')
  const driver = (settings.get('rendering/rendering_device/driver.windows') ?? 'vulkan').replace(/"/g, '')
  const method = (settings.get('rendering/renderer/rendering_method') ?? '').replace(/"/g, '')
  if (usesTransparency && windowsPresets.length > 0 && driver !== 'd3d12' && method !== 'gl_compatibility') {
    checks.push({
      status: 'warning',
      label: 'Windows transparency may be opaque',
      details: ['Most Vulkan drivers give opaque swap chains: set rendering/rendering_device/driver.windows="d3d12" or use the Compatibility renderer.'],
    })
  }

  const macPresets = presets.filter((preset) => preset.platform === 'macOS')
  const macProblems: string[] = []
  for (const preset of macPresets) {
    if (usesMicrophone && !(preset.options.get('privacy/microphone_usage_description') ?? '').trim()) {
      macProblems.push('Microphone access needs privacy/microphone_usage_description (NSMicrophoneUsageDescription).')
    }
    if (usesMicrophone && preset.options.get('codesign/entitlements/audio_input') !== 'true') {
      macProblems.push('A hardened-runtime app needs codesign/entitlements/audio_input=true for the microphone.')
    }
    if (accessoryAtLaunch && !(preset.options.get('application/additional_plist_content') ?? '').includes('LSUIElement')) {
      macProblems.push('Add <key>LSUIElement</key><true/> to application/additional_plist_content so no Dock icon appears at launch.')
    }
  }
  if (macPresets.length > 0) {
    checks.push(
      macProblems.length > 0
        ? { status: 'warning', label: 'macOS export keys for desktop features', details: [...new Set(macProblems)] }
        : { status: 'ok', label: 'macOS export keys match the used desktop features', details: [] },
    )
  }
  return checks
}
