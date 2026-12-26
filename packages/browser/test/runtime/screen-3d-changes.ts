// When a screen is drawn: after each change that the camera could see, and never without one. It needs a renderer:
// `node scripts/smoke-screen-3d-picture.mjs`. All of it runs with and without the low processor mode of Godot, which
// draws nothing, also no 3D scene, until something has changed.
import { Screen3D } from '@vue-godot/browser/screen-3d'
import {
  AnimatedSprite2D,
  AnimatedTexture,
  Animation,
  AnimationLibrary,
  AnimationPlayer,
  Button,
  Camera2D,
  Camera3D,
  CanvasLayer,
  CPUParticles2D,
  Color,
  ColorRect,
  Engine,
  GPUParticles2D,
  Image,
  ImageTexture,
  Label,
  Node2D,
  NodePath,
  OS,
  ParticleProcessMaterial,
  Shader,
  ShaderMaterial,
  Sprite2D,
  SpriteFrames,
  SubViewport,
  SubViewportContainer,
  TextureRect,
  Vector2,
  Vector2i,
  Vector3,
  VideoStreamPlayer,
  VideoStreamTheora,
  type Node,
} from 'godot'
import '@vue-godot/browser/register'
import { assert, equal, frames, Room, root } from './screen-3d-world'
import { createSuite, type RuntimeCase } from './suite-runner'

const RED = new Color(1, 0, 0, 1)
const BLUE = new Color(0, 0, 1, 1)
const FOUR = [RED, BLUE, new Color(0, 1, 0, 1), new Color(1, 1, 1, 1)]

function rect(color: Color, x = 0, y = 0, width = 100, height = 100): ColorRect {
  const item = new ColorRect()
  item.color = color
  item.position = new Vector2(x, y)
  item.size = new Vector2(width, height)
  return item
}
function plain(color: Color): ImageTexture {
  const image = Image.create_empty(100, 100, false, Image.Format.FORMAT_RGBA8)
  image.fill(color)
  return ImageTexture.create_from_image(image)
}
function sprite(): Sprite2D {
  const item = new Sprite2D()
  item.centered = false
  item.texture = plain(RED)
  return item
}
function blinking(): AnimatedTexture {
  const texture = new AnimatedTexture()
  texture.frames = FOUR.length
  for (const [index, color] of FOUR.entries()) {
    texture.set_frame_texture(index, plain(color))
    texture.set_frame_duration(index, 0.05)
  }
  return texture
}
const shaded = (code: string): ShaderMaterial => {
  const material = new ShaderMaterial()
  material.shader = new Shader()
  material.shader.code = `shader_type canvas_item;\n${code}`
  return material
}

interface Moving {
  node: Node
  /** What the test does in each frame. */
  step?: (frame: number) => void
  stop: () => void
  /** Godot itself does not go on with it in the low processor mode. */
  needsFrames?: boolean
  /** How many different pictures there are at least. */
  least?: number
  /** Seconds until the last of it is gone. */
  end?: number
}

/** What changes its picture in each frame or so, and most of it without a signal. */
const MOVING: Record<string, () => Moving> = {
  'a shader with TIME': () => {
    const node = rect(RED)
    node.material = shaded('void fragment() { COLOR = vec4(fract(TIME * 4.0), 0.0, 0.0, 1.0); }')
    return { node, stop: () => (node.material = shaded('void fragment() { COLOR = vec4(1.0); }')) }
  },
  'an AnimatedTexture in a TextureRect': () => {
    const node = new TextureRect()
    const texture = blinking()
    node.texture = texture
    return { node, stop: () => (texture.pause = true), needsFrames: true }
  },
  'an AnimatedTexture in a Sprite2D': () => {
    const node = sprite()
    const texture = blinking()
    node.texture = texture
    return { node, stop: () => (texture.pause = true), needsFrames: true }
  },
  CPUParticles2D: () => {
    const node = new CPUParticles2D()
    node.position = new Vector2(50, 50)
    node.lifetime = 0.2
    node.texture = plain(RED)
    node.initial_velocity_max = 400
    return { node, stop: () => (node.emitting = false), end: 0.45 }
  },
  GPUParticles2D: () => {
    const node = new GPUParticles2D()
    node.position = new Vector2(50, 50)
    node.lifetime = 0.2
    node.texture = plain(RED)
    const material = new ParticleProcessMaterial()
    material.initial_velocity_max = 400
    node.process_material = material
    return { node, stop: () => (node.emitting = false), end: 0.45 }
  },
  'a SubViewportContainer': () => {
    const node = new SubViewportContainer()
    node.size = new Vector2(100, 100)
    node.stretch = true
    const inside = new SubViewport()
    const item = rect(RED)
    inside.add_child(item)
    node.add_child(inside)
    return {
      node,
      step: (frame) => (item.position = new Vector2((frame % 10) * 10, 0)),
      stop: () => (inside.render_target_update_mode = SubViewport.UpdateMode.UPDATE_DISABLED),
    }
  },
  'the texture of another viewport': () => {
    const node = new TextureRect()
    const inside = new SubViewport()
    inside.size = new Vector2i(100, 100)
    inside.render_target_update_mode = SubViewport.UpdateMode.UPDATE_ALWAYS
    const item = rect(RED)
    inside.add_child(item)
    node.add_child(inside)
    node.texture = inside.get_texture()
    return {
      node,
      step: (frame) => (item.position = new Vector2((frame % 10) * 10, 0)),
      stop: () => (node.texture = plain(BLUE)),
    }
  },
  AnimatedSprite2D: () => {
    const node = new AnimatedSprite2D()
    const pictures = new SpriteFrames()
    for (const color of FOUR) pictures.add_frame('default', plain(color))
    pictures.set_animation_speed('default', 20)
    node.centered = false
    node.sprite_frames = pictures
    node.play('default')
    return { node, stop: () => node.stop() }
  },
  'an AnimationPlayer in the content': () => {
    const node = rect(RED)
    const animation = new Animation()
    const track = animation.add_track(Animation.TrackType.TYPE_VALUE)
    animation.track_set_path(track, new NodePath('.:modulate'))
    animation.track_insert_key(track, 0, new Color(1, 1, 1, 1))
    animation.track_insert_key(track, 0.5, new Color(0, 0, 0, 1))
    animation.length = 0.5
    animation.loop_mode = Animation.LoopMode.LOOP_PINGPONG
    const library = new AnimationLibrary()
    library.add_animation('blink', animation)
    const player = new AnimationPlayer()
    player.add_animation_library('', library)
    node.add_child(player)
    player.ready.connect(() => player.play('blink'))
    return { node, stop: () => player.pause() }
  },
  'a Control that a script turns': () => {
    const node = rect(RED)
    return { node, step: (frame) => (node.rotation = frame / 20), stop: () => {} }
  },
  'the color of a Sprite2D': () => {
    const node = sprite()
    return { node, step: (frame) => (node.modulate = new Color((frame % 10) / 10, 0, 0, 1)), stop: () => {} }
  },
  'an ImageTexture with new pixels': () => {
    const node = new TextureRect()
    const texture = plain(RED)
    node.texture = texture
    return {
      node,
      step: (frame) => {
        const image = texture.get_image()
        image.fill(new Color((frame % 10) / 10, 0, 0, 1))
        texture.update(image)
      },
      stop: () => {},
    }
  },
  'an AnimatedTexture as the icon of a button': () => {
    const node = new Button()
    const texture = blinking()
    node.icon = texture
    return { node, stop: () => (texture.pause = true), needsFrames: true }
  },
  'a Sprite2D that a script moves': () => {
    const node = sprite()
    return { node, step: (frame) => (node.position = new Vector2((frame % 10) * 10, 0)), stop: () => {} }
  },
  'a Sprite2D in a Node2D that a script moves': () => {
    const node = new Node2D()
    node.add_child(sprite())
    return { node, step: (frame) => (node.position = new Vector2((frame % 10) * 10, 0)), stop: () => {} }
  },
  'a CanvasLayer that a script moves': () => {
    const node = new CanvasLayer()
    node.add_child(rect(RED))
    return { node, step: (frame) => (node.offset = new Vector2((frame % 10) * 10, 0)), stop: () => {} }
  },
  'a Camera2D that a script moves': () => {
    const node = new Node2D()
    const camera = new Camera2D()
    camera.anchor_mode = Camera2D.AnchorMode.ANCHOR_MODE_FIXED_TOP_LEFT
    node.add_child(sprite())
    node.add_child(camera)
    return { node, step: (frame) => (camera.position = new Vector2((frame % 10) * -10, 0)), stop: () => {} }
  },
  VideoStreamPlayer: () => {
    const node = new VideoStreamPlayer()
    const stream = new VideoStreamTheora()
    stream.file = 'res://video.ogv'
    node.stream = stream
    node.loop = true
    node.expand = true
    node.size = new Vector2(200, 100)
    node.ready.connect(() => node.play())
    // The video has four pictures, and two of them are nearly the same.
    return { node, stop: () => (node.paused = true), least: 2 }
  },
}

const picturesOf = (screen: Screen3D): string => {
  const image = screen.texture.get_image()
  image.resize(40, 20, Image.Interpolation.INTERPOLATE_NEAREST)
  return image.get_data().hex_encode()
}

async function moves({ room, isLow }: { room: Room; isLow: boolean }, name: string, make: () => Moving): Promise<string | null> {
  const screen = new Screen3D({ resolution: [200, 100], width: 1 })
  screen.node.position = new Vector3(0, 0, 0)
  room.node.add_child(screen.node)
  const wall = rect(new Color(0.2, 0.2, 0.2, 1), 0, 0, 200, 100)
  screen.viewport.add_child(wall)
  await frames(3)
  const { node, step, stop, needsFrames, least = 3, end = 0.05 } = make()
  screen.viewport.add_child(node)
  try {
    const seen = new Set<string>()
    const most = isLow && needsFrames ? 20 : 150
    for (let frame = 0; frame < most && seen.size < least; frame++) {
      step?.(frame)
      await frames(1)
      if (frame % 4 === 3) seen.add(picturesOf(screen))
    }
    if (seen.size < least && !(isLow && needsFrames)) return `${name}: only ${seen.size} pictures`
    stop()
    await new Promise((resolve) => setTimeout(resolve, end * 1000))
    const before = screen.drawCount
    await frames(20)
    if (screen.drawCount !== before) return `${name}: drawn ${screen.drawCount - before} times after its end`
    // Godot draws once more than the screen does, for the last change.
    const last = picturesOf(screen)
    screen.redraw()
    await frames(3)
    return picturesOf(screen) === last ? null : `${name}: the last picture is old`
  } finally {
    screen.dispose()
    await frames(2)
  }
}

/** With and without the low processor mode. */
const inBoth =
  (run: (at: { room: Room; isLow: boolean }) => unknown): RuntimeCase[1] =>
  async () => {
    for (const isLow of [false, true]) {
      OS.low_processor_usage_mode = isLow
      await frames(2)
      const room = new Room()
      try {
        await run({ room, isLow })
      } catch (error) {
        throw new Error(`low processor mode ${isLow ? 'on' : 'off'}: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        await room.close()
        OS.low_processor_usage_mode = false
      }
    }
  }

const drawnByGodot = (): number => Number(Engine.get_frames_drawn())

export default createSuite(() => [
  [
    'what moves by itself is drawn, and nothing is drawn after its end',
    inBoth(async (at) => {
      const wrong: string[] = []
      // One after the other: in the low processor mode the frames of one would help the next.
      for (const [name, make] of Object.entries(MOVING)) {
        const problem = await moves(at, name, make)
        if (problem) wrong.push(problem)
      }
      equal(wrong, [], 'wrong')
    }),
  ],
  [
    'a still screen costs nothing, and one change is there two frames later',
    inBoth(async ({ room, isLow }) => {
      const screen = room.add(new Screen3D({ resolution: [200, 100], width: 1 }))
      const label = new Label()
      label.text = 'one'
      const plate = rect(RED, 0, 50, 100, 50)
      screen.viewport.add_child(label)
      screen.viewport.add_child(plate)
      await frames(10)
      const still = async (when: string): Promise<void> => {
        await frames(4)
        const [screens, all] = [screen.drawCount, drawnByGodot()]
        await frames(30)
        equal(screen.drawCount - screens, 0, `drawings ${when}`)
        if (isLow) equal(drawnByGodot() - all, 0, `frames of Godot ${when}`)
        else assert(drawnByGodot() - all >= 29, `Godot drew only ${drawnByGodot() - all} frames ${when}`)
      }
      await still('at first')
      const change = async (what: string, act: () => void): Promise<void> => {
        const [draws, before] = [screen.drawCount, picturesOf(screen)]
        act()
        await frames(2)
        equal(screen.drawCount - draws, 1, `drawings after ${what}`)
        assert(picturesOf(screen) !== before, `${what} is not in the picture`)
        await still(`after ${what}`)
      }
      await change('a text', () => (label.text = 'WWWW'))
      await change('a color', () => (plate.color = BLUE))
      // Godot does not tell this one, and nothing else changes.
      plate.set_instance_shader_parameter('none', 0)
      await change('redraw()', () => {
        plate.modulate = new Color(0, 0, 0, 1)
        screen.redraw()
      })
      const draws = screen.drawCount
      screen.redraw()
      await frames(2)
      equal(screen.drawCount - draws, 1, 'drawings after redraw() alone')
      await still('after redraw() alone')
    }),
  ],
  [
    'what Godot does not tell needs redraw() or update: always',
    inBoth(async ({ room }) => {
      const screen = room.add(new Screen3D({ resolution: [200, 100], width: 1 }))
      const plain = rect(RED, 0, 0, 200, 50)
      screen.viewport.add_child(plain)
      const plate = rect(RED, 0, 50, 200, 50)
      const once = shaded('uniform vec4 shade; void fragment() { COLOR = shade; }')
      plate.material = once
      screen.viewport.add_child(plate)
      await frames(5)
      const drawings = async (count: number): Promise<number> => {
        const before = screen.drawCount
        await frames(count)
        return screen.drawCount - before
      }
      const silent: Record<string, () => void> = {
        'the color of a control': () => (plain.modulate = new Color(0, 0, 0, 1)),
        'a parameter of a shader': () => once.set_shader_parameter('shade', BLUE),
        'another material': () => (plate.material = shaded('void fragment() { COLOR = vec4(fract(TIME), 0.0, 0.0, 1.0); }')),
      }
      for (const [name, change] of Object.entries(silent)) {
        const before = picturesOf(screen)
        change()
        equal(await drawings(4), 0, `drawings after ${name}`)
        screen.redraw()
        assert((await drawings(2)) > 0, `${name}: not drawn after redraw()`)
        assert(picturesOf(screen) !== before, `${name} is not in the picture`)
      }
      // `redraw()` looks at the material again, and this one never rests.
      assert((await drawings(20)) >= 18, 'the shader with TIME stands still')
      plate.material = once
      await frames(4)
      equal(await drawings(10), 0, 'drawings without the shader')

      screen.configure({ update: 'always' })
      assert((await drawings(20)) >= 18, 'not drawn in each frame')
      room.camera.rotation = new Vector3(0, Math.PI, 0)
      await frames(4)
      equal(await drawings(10), 0, 'drawings behind the camera')
      room.camera.rotation = new Vector3(0, 0, 0)
      await frames(4)
      assert((await drawings(20)) >= 18, 'not drawn in each frame again')
      screen.configure({ update: 'auto' })
      await frames(4)
      equal(await drawings(10), 0, 'drawings with auto')
    }),
  ],
  [
    'a camera that turns to a screen shows its latest state, also one of another viewport',
    inBoth(async ({ room }) => {
      const screen = room.add(new Screen3D({ resolution: [200, 100], width: 1 }))
      const plate = rect(RED, 0, 0, 200, 100)
      screen.viewport.add_child(plate)
      await frames(5)
      const { camera } = room
      const color = (): number[] => {
        const { r, b } = screen.texture.get_image().get_pixel(100, 50)
        return [Math.round(r), Math.round(b)]
      }
      equal(color(), [1, 0], 'at first')
      camera.rotation = new Vector3(0, Math.PI, 0)
      await frames(5)
      const draws = screen.drawCount
      plate.color = BLUE
      await frames(10)
      equal([screen.drawCount - draws, color()], [0, [1, 0]], 'behind the camera')
      camera.rotation = new Vector3(0, 0, 0)
      await frames(2)
      equal([screen.drawCount - draws, color()], [1, [0, 1]], 'in front of it again')

      camera.rotation = new Vector3(0, Math.PI, 0)
      await frames(5)
      plate.color = RED
      await frames(5)
      const mirror = new SubViewport()
      mirror.size = new Vector2i(64, 64)
      mirror.render_target_update_mode = SubViewport.UpdateMode.UPDATE_ALWAYS
      mirror.world_3d = camera.get_world_3d()
      const second = new Camera3D()
      second.position = new Vector3(0, 0, 2)
      mirror.add_child(second)
      root().add_child(mirror)
      await frames(6)
      equal(color(), [1, 0], 'in front of the camera of another viewport')
      mirror.queue_free()
    }),
  ],
])
