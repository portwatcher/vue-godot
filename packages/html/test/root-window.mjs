/** `scale` and `visible` as Godot 4.8 gives them for a root window of `size` pixels. */
export function setRootWindow({ size, scale, visible }) {
  globalThis.__vueGodotHtmlMockRootWindow = {
    size,
    get_final_transform: () => ({
      x: { x: scale.x, y: 0 },
      y: { x: 0, y: scale.y },
      origin: { x: 0, y: 0 },
    }),
    get_visible_rect: () => ({ size: visible }),
  }
}

/** Stretch disabled and `Window.content_scale_factor = 3`. */
export const IPHONE_17 = {
  size: { x: 1206, y: 2622 },
  scale: { x: 3, y: 3 },
  visible: { x: 402, y: 874 },
}

export function clearWindow() {
  delete globalThis.__vueGodotHtmlMockDisplayServer
  delete globalThis.__vueGodotHtmlMockRootWindow
}
