import { CanvasLayer, Color, Control, Label, MarginContainer, PanelContainer, StyleBoxFlat, TextServer, type Window } from 'godot'

const MOST_LINES = 24

/** The error on top of the app. The app below still gets the mouse and the keys. */
export class ErrorPanel {
  private layer: CanvasLayer | null = null
  private label: Label | null = null

  constructor(private readonly root: () => Window | null) {}

  show(text: string): void {
    const label = this.label ?? this.create()
    if (!label) return
    const lines = text.trimEnd().split('\n')
    label.text = lines.length > MOST_LINES ? [...lines.slice(0, MOST_LINES), '…'].join('\n') : lines.join('\n')
  }

  hide(): void {
    this.layer?.queue_free()
    this.layer = null
    this.label = null
  }

  private create(): Label | null {
    const root = this.root()
    if (!root) return null
    const layer = new CanvasLayer()
    layer.name = 'VueGodotDevError'
    layer.layer = 128
    const panel = new PanelContainer()
    const back = new StyleBoxFlat()
    back.bg_color = new Color(0.13, 0.05, 0.06, 0.94)
    back.border_color = new Color(0.95, 0.35, 0.35)
    back.border_width_top = 3
    panel.add_theme_stylebox_override('panel', back)
    panel.set_anchors_and_offsets_preset(Control.LayoutPreset.PRESET_BOTTOM_WIDE)
    panel.grow_vertical = Control.GrowDirection.GROW_DIRECTION_BEGIN
    const space = new MarginContainer()
    for (const side of ['left', 'top', 'right', 'bottom']) space.add_theme_constant_override(`margin_${side}`, 14)
    const label = new Label()
    label.autowrap_mode = TextServer.AutowrapMode.AUTOWRAP_ARBITRARY
    label.add_theme_color_override('font_color', new Color(1, 0.86, 0.86))
    label.add_theme_font_size_override('font_size', 14)
    for (const control of [panel, space, label]) control.mouse_filter = Control.MouseFilter.MOUSE_FILTER_IGNORE
    space.add_child(label)
    panel.add_child(space)
    layer.add_child(panel)
    // The tree can be busy with its children when the app starts.
    root.call_deferred('add_child', layer)
    this.layer = layer
    this.label = label
    return label
  }
}
