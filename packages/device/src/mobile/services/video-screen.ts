import { ClassDB, ColorRect, Control, Engine, ExternalTexture, RenderingServer, SceneTree, Shader, ShaderMaterial, SubViewport, Vector2, Vector2i, Vector4 } from 'godot'
import type { RID, Texture2D } from 'godot'
import type { NativeVideoFrame } from '../native/bridge.js'

/** `start` and `turn` say where the picture lies in the texture: a decoder adds an edge, and a phone films on its side. */
const shader = (sampler: string): string => `shader_type canvas_item;
render_mode unshaded, blend_disabled;
uniform ${sampler} picture;
uniform vec2 start = vec2(0.0);
uniform vec4 turn = vec4(1.0, 0.0, 0.0, 1.0);
void fragment() {
	COLOR = vec4(texture(picture, start + vec2(dot(turn.xy, UV), dot(turn.zw, UV))).rgb, 1.0);
}
`
const shaders = new Map<string, Shader>()
function shaderFor(sampler: string): Shader {
  let known = shaders.get(sampler)
  if (!known) {
    known = new Shader()
    known.code = shader(sampler)
    shaders.set(sampler, known)
  }
  return known
}

/**
 * The picture of a decoder as a common texture. The decoder writes into the memory of the graphics chip, and a small
 * viewport draws it once for each new picture: the bytes never come to Godot or to JavaScript.
 *
 * Android writes into one texture of a kind that only a shader of its own can read. iOS gives another texture each time.
 */
export class VideoScreen {
  private readonly source: ExternalTexture | null
  private readonly material = new ShaderMaterial()
  private viewport: SubViewport | null = null
  private rect: ColorRect | null = null
  private picture: Texture2D | null = null
  /** The texture on the screen, and the one before: the graphics chip can still read it. */
  private shown: RID | null = null
  private old: RID | null = null

  constructor(isExternal: boolean) {
    this.source = isExternal ? new ExternalTexture() : null
    this.material.shader = shaderFor(isExternal ? 'samplerExternalOES' : 'sampler2D')
    if (this.source) this.material.set_shader_parameter('picture', this.source)
  }

  /** Where Android writes; 0 on iOS. */
  get target(): number {
    return this.source ? Number(this.source.get_external_texture_id()) : 0
  }
  get texture(): Texture2D | null {
    return this.picture
  }

  draw({ width, height, start, turn, handle }: NativeVideoFrame): void {
    const viewport = (this.viewport ??= this.open())
    if (Number(viewport.size.x) !== width || Number(viewport.size.y) !== height) {
      viewport.size = new Vector2i(width, height)
      this.rect!.size = new Vector2(width, height)
    }
    this.material.set_shader_parameter('start', new Vector2(...start))
    this.material.set_shader_parameter('turn', new Vector4(...turn))
    if (handle) this.take(handle, width, height)
    viewport.render_target_update_mode = SubViewport.UpdateMode.UPDATE_ONCE
    this.picture ??= viewport.get_texture()
  }
  private open(): SubViewport {
    const tree: unknown = Engine.get_main_loop()
    if (!(tree instanceof SceneTree)) throw new Error('A video needs a SceneTree as the main loop.')
    const viewport = new SubViewport()
    // An engine without 3D has no such property.
    if (ClassDB.class_exists('Node3D')) viewport.disable_3d = true
    viewport.gui_disable_input = true
    viewport.render_target_clear_mode = SubViewport.ClearMode.CLEAR_MODE_NEVER
    viewport.render_target_update_mode = SubViewport.UpdateMode.UPDATE_DISABLED
    const rect = (this.rect = new ColorRect())
    rect.material = this.material
    rect.mouse_filter = Control.MouseFilter.MOUSE_FILTER_IGNORE
    viewport.add_child(rect)
    tree.root.add_child(viewport)
    return viewport
  }
  private take(handle: number, width: number, height: number): void {
    if (this.old) RenderingServer.free_rid(this.old)
    this.old = this.shown
    this.shown = RenderingServer.texture_create_from_native_handle(RenderingServer.TextureType.TEXTURE_TYPE_2D, FORMAT_RGBA8, handle, width, height, 1)
    RenderingServer.material_set_param(this.material.get_rid(), 'picture', this.shown)
  }

  close(): void {
    this.viewport?.queue_free()
    this.viewport = this.rect = this.picture = null
    for (const texture of [this.old, this.shown]) if (texture) RenderingServer.free_rid(texture)
    this.old = this.shown = null
  }
}

/** `Image.Format.FORMAT_RGBA8` */
const FORMAT_RGBA8 = 5
