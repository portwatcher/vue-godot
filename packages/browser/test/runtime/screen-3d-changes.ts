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
  GPUParticles2D,
  Image,
  ImageTexture,
  Label,
  Node2D,
  NodePath,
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
import { drawnByGodot, inBothModes, type Mode, type Movement, pictureOf, problemOf } from './screen-3d-moving'
import { createSuite, type RuntimeCase } from './suite-runner'

/** Seconds that particles live here. The painter draws for 0.1 more, for the last picture without any of them. */
const LIFETIME = 0.2
const PARTICLES_END = LIFETIME + 0.1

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
const shaded = (code: string, type = 'canvas_item'): ShaderMaterial => {
  const material = new ShaderMaterial()
  material.shader = new Shader()
  material.shader.code = `shader_type ${type};\n${code}`
  return material
}

interface Moving extends Movement {
  node: Node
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
    node.lifetime = LIFETIME
    node.texture = plain(RED)
    node.initial_velocity_max = 400
    return { node, stop: () => (node.emitting = false), end: PARTICLES_END }
  },
  GPUParticles2D: () => {
    const node = new GPUParticles2D()
    node.position = new Vector2(50, 50)
    node.lifetime = LIFETIME
    node.texture = plain(RED)
    // The shader of a ParticleProcessMaterial takes the OpenGL of a virtual Mac 10 s, and the next app waits 2 minutes.
    node.process_material = shaded('void start() { VELOCITY = vec3(400.0 * fract(float(NUMBER) * 0.37), 0.0, 0.0); }', 'particles')
    return { node, stop: () => (node.emitting = false), end: PARTICLES_END }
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
  // Unlike its position, the offset of a camera moves no node. The same goes for its smoothing.
  'the offset of a Camera2D': () => {
    const node = new Node2D()
    const camera = new Camera2D()
    camera.anchor_mode = Camera2D.AnchorMode.ANCHOR_MODE_FIXED_TOP_LEFT
    node.add_child(sprite())
    node.add_child(camera)
    return { node, step: (frame) => (camera.offset = new Vector2((frame % 10) * -10, 0)), stop: () => {} }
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

/** `place` counts the screens of a room. They are next to each other, because Godot would draw all of a pile. */
async function moves({ room, isLow }: Mode<Room>, name: string, make: () => Moving, place = 0): Promise<string | null> {
  const [x, y] = [(place % 4) - 1.5, Math.floor(place / 4) - 2]
  const screen = room.add(new Screen3D({ resolution: [200, 100], width: 1 }), x * 1.1, y * 0.6, -2)
  screen.viewport.add_child(rect(new Color(0.2, 0.2, 0.2, 1), 0, 0, 200, 100))
  await frames(3)
  const moving = make()
  screen.viewport.add_child(moving.node)
  try {
    return await problemOf(screen, isLow, name, moving)
  } finally {
    screen.dispose()
    await frames(2)
  }
}

const inBoth = (run: (mode: Mode<Room>) => unknown): RuntimeCase[1] => inBothModes(() => new Room(), run)


export default createSuite(() => [
  [
    'what moves by itself is drawn, and nothing is drawn after its end',
    inBoth(async (at) => {
      const all = Object.entries(MOVING)
      const problems: (string | null)[] = []
      if (at.isLow) {
        // One after the other: the frames of one would help the next.
        for (const [name, make] of all) problems.push(await moves(at, name, make))
      } else {
        // Godot draws each frame anyway, and each screen has a painter of its own.
        problems.push(...(await Promise.all(all.map(([name, make], place) => moves(at, name, make, place)))))
      }
      equal(problems.filter(Boolean), [], 'wrong')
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
        const [draws, before] = [screen.drawCount, pictureOf(screen)]
        act()
        await frames(2)
        equal(screen.drawCount - draws, 1, `drawings after ${what}`)
        assert(pictureOf(screen) !== before, `${what} is not in the picture`)
        await still(`after ${what}`)
      }
      await change('a text', () => (label.text = 'WWWW'))
      await change('a color', () => (plate.color = BLUE))
      await change('a control that is gone', () => label.free())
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
        const before = pictureOf(screen)
        change()
        equal(await drawings(4), 0, `drawings after ${name}`)
        screen.redraw()
        assert((await drawings(2)) > 0, `${name}: not drawn after redraw()`)
        assert(pictureOf(screen) !== before, `${name} is not in the picture`)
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
