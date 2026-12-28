import { Color, Gradient, GradientTexture2D, PackedColorArray, PackedFloat32Array, StyleBoxFlat, Theme, Vector2 } from 'godot'

const KNOB = 26

function track(color: string): StyleBoxFlat {
  const box = new StyleBoxFlat()
  box.bg_color = Color.html(color)
  box.set_corner_radius_all(4)
  box.content_margin_top = 4
  box.content_margin_bottom = 4
  return box
}

/** A round handle: white, with an edge that shows on a white card too. */
function knob(): GradientTexture2D {
  const colors = new Gradient()
  colors.offsets = new PackedFloat32Array([0.7, 0.76, 0.93, 1])
  colors.colors = new PackedColorArray(['#ffffff', '#5b6ee1', '#5b6ee1', '#5b6ee100'].map((color) => Color.html(color)))
  const texture = new GradientTexture2D()
  texture.gradient = colors
  texture.fill = GradientTexture2D.Fill.FILL_RADIAL
  texture.fill_from = new Vector2(0.5, 0.5)
  texture.fill_to = new Vector2(1, 0.5)
  texture.width = KNOB
  texture.height = KNOB
  return texture
}

/** What CSS does not reach: the parts of a slider. */
export function theme(): Theme {
  const result = new Theme()
  result.set_stylebox('slider', 'HSlider', track('#8c9ad466'))
  result.set_stylebox('grabber_area', 'HSlider', track('#5b6ee1'))
  result.set_stylebox('grabber_area_highlight', 'HSlider', track('#5b6ee1'))
  for (const part of ['grabber', 'grabber_highlight']) result.set_icon(part, 'HSlider', knob())
  return result
}
