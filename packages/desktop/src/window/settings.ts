// Project settings that desktop windows depend on. The same rules run at run
// time (console warnings, feature status) and in `vue-godot doctor`.
import { OS, ProjectSettings } from 'godot'

export interface DesktopSettingsSnapshot {
  perPixelTransparencyAllowed: boolean
  embedSubwindows: boolean
  rootTransparent: boolean
  rootTransparentBackground: boolean
  windowsRenderingDriver: string
  renderingMethod: string
}

export interface DesktopSettingsNeeds {
  transparent?: boolean
  /** Opens OS windows besides the main window. */
  extraWindows?: boolean
  /** Transparency on the main (root) window. */
  rootTransparent?: boolean
}

export interface DesktopSettingIssue {
  severity: 'error' | 'warning'
  setting: string
  message: string
}

/** Pure rules, shared with the CLI doctor (which reads project.godot). */
export function desktopSettingIssues(settings: DesktopSettingsSnapshot, needs: DesktopSettingsNeeds): DesktopSettingIssue[] {
  const issues: DesktopSettingIssue[] = []
  if ((needs.transparent || needs.rootTransparent) && !settings.perPixelTransparencyAllowed) {
    issues.push({
      severity: 'error',
      setting: 'display/window/per_pixel_transparency/allowed',
      message: 'Transparent windows need display/window/per_pixel_transparency/allowed=true.',
    })
  }
  if (needs.extraWindows && settings.embedSubwindows) {
    issues.push({
      severity: 'error',
      setting: 'display/window/subwindows/embed_subwindows',
      message: 'Separate OS windows need display/window/subwindows/embed_subwindows=false; otherwise Godot draws them inside the main window.',
    })
  }
  if (needs.rootTransparent && !(settings.rootTransparent && settings.rootTransparentBackground)) {
    issues.push({
      severity: 'warning',
      setting: 'display/window/size/transparent',
      message:
        'A transparent main window should start transparent: set display/window/size/transparent=true and rendering/viewport/transparent_background=true, or the first frames are opaque.',
    })
  }
  if ((needs.transparent || needs.rootTransparent) && settings.windowsRenderingDriver === 'vulkan') {
    issues.push({
      severity: 'warning',
      setting: 'rendering/rendering_device/driver.windows',
      message:
        'On Windows most Vulkan drivers give opaque swap chains: use rendering/rendering_device/driver.windows="d3d12" or the Compatibility renderer for transparent windows.',
    })
  }
  return issues
}

function setting(name: string, fallback: unknown): unknown {
  try {
    return ProjectSettings.has_setting(name) ? ProjectSettings.get_setting(name, fallback) : fallback
  } catch {
    return fallback
  }
}

export function readDesktopSettings(): DesktopSettingsSnapshot {
  return {
    perPixelTransparencyAllowed: setting('display/window/per_pixel_transparency/allowed', false) === true,
    embedSubwindows: setting('display/window/subwindows/embed_subwindows', true) !== false,
    rootTransparent: setting('display/window/size/transparent', false) === true,
    rootTransparentBackground: setting('rendering/viewport/transparent_background', false) === true,
    windowsRenderingDriver: String(setting('rendering/rendering_device/driver.windows', 'vulkan')),
    renderingMethod: String(setting('rendering/renderer/rendering_method', 'forward_plus')),
  }
}

const warned = new Set<string>()

/** Warn once per setting; returns the issues for callers that report them. */
export function warnDesktopSettings(needs: DesktopSettingsNeeds): DesktopSettingIssue[] {
  // The Windows renderer note matters only when running on Windows.
  const onWindows = (() => {
    try {
      return OS.has_feature('windows')
    } catch {
      return false
    }
  })()
  const issues = desktopSettingIssues(readDesktopSettings(), needs).filter(
    (issue) => onWindows || issue.setting !== 'rendering/rendering_device/driver.windows',
  )
  for (const issue of issues) {
    if (warned.has(issue.setting)) continue
    warned.add(issue.setting)
    console.warn(`[vue-godot/desktop] ${issue.message}`)
  }
  return issues
}
