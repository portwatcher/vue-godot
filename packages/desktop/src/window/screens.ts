// Screens as Godot reports them, converted to the pure geometry types.
import { DisplayServer } from 'godot'
import { coordinateModelFor, pointScaleFor } from './geometry.js'
import type { CoordinateModel, ScreenInfo } from './geometry.js'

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

export function isDisplayWindowMinimized(id: number): boolean {
  if (id < 0 || !canQueryWindowMinimized()) return false
  try {
    const minimized = DisplayServer.WindowMode?.WINDOW_MODE_MINIMIZED
    return typeof minimized === 'number' && DisplayServer.window_get_mode(id) === minimized
  } catch {
    return false
  }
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
