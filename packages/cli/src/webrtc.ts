import * as fs from 'node:fs'
import * as path from 'node:path'
import { addonLibraries, parseExportPresets, readIfPresent } from './godotConfig.js'
import type { PlatformDoctorCheck } from './godotConfig.js'

const ADDON = 'addons/vuegodot_webrtc'

/** The platforms of export presets, by their names in a .gdextension. */
const PRESET_SYSTEMS: Readonly<Record<string, string>> = {
  Android: 'android',
  Linux: 'linux',
  'Linux/X11': 'linux',
  macOS: 'macos',
  Web: 'web',
  'Windows Desktop': 'windows',
  iOS: 'ios',
}

/* ------------------------------------------------------------------ */
/*  integrate --webrtc                                                */
/* ------------------------------------------------------------------ */

/** Puts the classes of WebRTC on `globalThis` in a generated main.ts, after the ones of `@vue-godot/browser`. */
export function addWebrtcToMainTs(source: string): string {
  if (source.includes('@vue-godot/webrtc')) return source
  const runtimeImport = "import { createApp } from '@vue-godot/runtime-tscn'\n"
  if (!source.includes(runtimeImport)) {
    throw new Error("Cannot find createApp in main.ts: import '@vue-godot/browser/register' and '@vue-godot/webrtc/register' by hand.")
  }
  const install = '\ninstallBrowserAPIs()\n'
  if (source.includes(install)) {
    return source
      .replace(runtimeImport, `${runtimeImport}import { installWebRTC } from '@vue-godot/webrtc'\n`)
      .replace(install, `${install}installWebRTC()\n`)
  }
  return source.replace(runtimeImport, `import '@vue-godot/browser/register'\nimport '@vue-godot/webrtc/register'\n${runtimeImport}`)
}

export function applyWebrtcIntegration(vueDir: string, cwd: string): void {
  const file = path.join(vueDir, 'src', 'main.ts')
  fs.writeFileSync(file, addWebrtcToMainTs(fs.readFileSync(file, 'utf-8')))
  console.log(`  updated ${path.relative(cwd, file)} (WebRTC)`)
}

/* ------------------------------------------------------------------ */
/*  doctor                                                            */
/* ------------------------------------------------------------------ */

/** WebRTC checks: the add-on with all its libraries, and export presets for platforms where it has none. */
export function diagnoseWebrtcProject(targetDir: string, usesWebrtcPackage: boolean): PlatformDoctorCheck[] {
  if (!usesWebrtcPackage) return []
  const libraries = addonLibraries(targetDir, ADDON)
  if (!libraries) {
    return [{ status: 'error', label: 'vuegodot_webrtc add-on not found', details: [`Extract its release ZIP to ${ADDON}.`] }]
  }
  const checks: PlatformDoctorCheck[] = [
    libraries.all.length === 0 || libraries.missing.length > 0
      ? {
          status: 'error',
          label: 'vuegodot_webrtc add-on is incomplete',
          details: [...libraries.missing.map((file) => `${file} is missing.`), `Extract its release ZIP to ${ADDON} again.`],
        }
      : { status: 'ok', label: 'vuegodot_webrtc add-on present', details: [] },
  ]
  const presets = parseExportPresets(readIfPresent(path.join(targetDir, 'export_presets.cfg')))
  const without = [...new Set(presets.map(({ platform }) => platform))].filter(
    (platform) => platform in PRESET_SYSTEMS && !libraries.systems.includes(PRESET_SYSTEMS[platform]),
  )
  if (without.length > 0) {
    checks.push({
      status: 'warning',
      label: `vuegodot_webrtc has no library for ${without.join(', ')}`,
      details: ['There is no RTCPeerConnection in such an app. Ask isWebRTCSupported() before you use it.'],
    })
  }
  return checks
}
