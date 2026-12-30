// Screens as Godot reports them, converted to the pure geometry types.
import { DisplayServer } from 'godot'
import type { Vector2i } from 'godot'
import { coordinateModelFor, pointScaleFor, screenAt, windowInsets } from './geometry.js'
import type { CoordinateModel, DesktopWindowInsets, Rect, ScreenInfo } from './geometry.js'

export function displayServerName(): string {
  try {
    return String(DisplayServer.get_name())
  } catch {
    return ''
  }
}

export function canQueryWindowMinimized(): boolean {
  const server = displayServerName()
  return server !== '' && server !== 'headless' && server !== 'Wayland'
}

/** Null when the display server does not say it. */
function displayWindowMode(id: number): DisplayServer.WindowMode | null {
  if (id < 0 || !canQueryWindowMinimized()) return null
  try {
    return DisplayServer.window_get_mode(id)
  } catch {
    return null
  }
}

export function isDisplayWindowMinimized(id: number): boolean {
  const mode = displayWindowMode(id)
  return mode !== null && mode === DisplayServer.WindowMode?.WINDOW_MODE_MINIMIZED
}

/** Whether the window fills its screen: maximized or full screen. */
export function isDisplayWindowExpanded(id: number): boolean {
  const mode = displayWindowMode(id)
  const { WINDOW_MODE_WINDOWED: windowed, WINDOW_MODE_MINIMIZED: minimized } = DisplayServer.WindowMode ?? {}
  return mode !== null && windowed !== undefined && mode !== windowed && mode !== minimized
}

/** What the title bar and the borders of a window take now. Null while there is no OS window, or while it is minimized. */
export function displayWindowInsets(id: number): DesktopWindowInsets | null {
  if (id < 0 || isDisplayWindowMinimized(id)) return null
  const rect = (position: Vector2i, size: Vector2i): Rect => ({
    x: Number(position.x),
    y: Number(position.y),
    width: Number(size.x),
    height: Number(size.y),
  })
  const content = rect(DisplayServer.window_get_position(id), DisplayServer.window_get_size(id))
  const decorated = rect(
    DisplayServer.window_get_position_with_decorations(id),
    DisplayServer.window_get_size_with_decorations(id),
  )
  const screen = screenAt(listScreens(), { x: content.x + content.width / 2, y: content.y + content.height / 2 })
  return windowInsets(content, decorated, screen.scale, displayServerName())
}

export function coordinateModel(): CoordinateModel {
  return coordinateModelFor(displayServerName())
}

export function listScreens(): ScreenInfo[] {
  const name = displayServerName()
  const model = coordinateModelFor(name)
  let count = 0
  try {
    count = Number(DisplayServer.get_screen_count())
  } catch {
    count = 0
  }
  if (!(count > 0)) {
    return [
      {
        index: 0,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        usable: { x: 0, y: 0, width: 1920, height: 1080 },
        scale: 1,
        primary: true,
      },
    ]
  }
  const maxScale = Number(DisplayServer.screen_get_max_scale())
  const primary = Number(DisplayServer.get_primary_screen())
  const screens: ScreenInfo[] = []
  for (let index = 0; index < count; index++) {
    const position = DisplayServer.screen_get_position(index)
    const size = DisplayServer.screen_get_size(index)
    const usable = DisplayServer.screen_get_usable_rect(index)
    screens.push({
      index,
      bounds: { x: Number(position.x), y: Number(position.y), width: Number(size.x), height: Number(size.y) },
      usable: {
        x: Number(usable.position.x),
        y: Number(usable.position.y),
        width: Number(usable.size.x),
        height: Number(usable.size.y),
      },
      scale: pointScaleFor({
        model,
        displayServerName: name,
        maxScale,
        screenScale: Number(DisplayServer.screen_get_scale(index)),
        screenDpi: Number(DisplayServer.screen_get_dpi(index)),
      }),
      primary: index === primary,
    })
  }
  return screens
}
