// When a page on a 3D screen is drawn: after each change that the camera could see, and never without one, with and
// without the low processor mode of Godot. It needs a renderer: `node scripts/screens.mjs --pictures`.
import '../../bench/browser'
import '../../src/install'
import {
  AnimatedTexture,
  Callable,
  Camera3D,
  Color,
  ColorRect,
  type Control,
  type Dictionary,
  Engine,
  Image,
  ImageTexture,
  MeshInstance3D,
  Node3D,
  Shader,
  ShaderMaterial,
  TextureRect,
  Vector3,
  VideoStreamPlayer,
  VideoStreamTheora,
  BoxMesh,
} from 'godot'
import { h, nextTick, reactive } from 'vue'
import { drawnByGodot, inBothModes, type Mode, type Movement, pictureOf, problemOf } from '../../../browser/test/runtime/screen-3d-moving'
import { assert, equal, frames } from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import type { PageScreen3D } from '../../src/godot/page-screen-3d'
import { SceneView } from '../../src/godot/scene-view'
import type { GodotViewElement, HTMLElement, HTMLInputElement, HTMLVideoElement } from '../../src/index'
import type { PlayingStream } from '../../src/platform'
import { find, PageRoom } from './page-room'

const COLORS = [new Color(1, 0, 0, 1), new Color(0, 0, 1, 1), new Color(0, 1, 0, 1), new Color(1, 1, 0, 1)]

function filled(color: Color): ImageTexture {
  const image = Image.create_empty(16, 16, false, Image.Format.FORMAT_RGBA8)
  image.fill(color)
  return ImageTexture.create_from_image(image)
}
function add(page: PageScreen3D, name: string, style: string): HTMLElement {
  const element = page.document.createElement(name) as HTMLElement
  element.setAttribute('style', style)
  page.document.body.append(element)
  return element
}
/** A Godot control in a `<godot-view>`. */
function view(page: PageScreen3D, control: Control): Pick<Movement, 'stop'> & { release: () => void } {
  const element = add(page, 'godot-view', 'display: block; width: 400px; height: 300px') as GodotViewElement
  element.control = control
  return {
    stop: () => {},
    release: () => {
      element.control = null
      control.queue_free()
    },
  }
}

interface PageMovement extends Movement {
  release?: () => void
}

const MOVING: Record<string, (page: PageScreen3D) => PageMovement> = {
  'an animation of the CSS': (page) => {
    const element = add(page, 'div', 'width: 300px; height: 300px')
    element.className = 'turning'
    return { stop: () => (element.className = '') }
  },
  'a transition of the CSS': (page) => {
    const element = add(page, 'div', 'width: 300px; height: 300px; background: #00f; opacity: 1; transition: opacity 0.4s linear')
    return { step: (frame) => frame === 4 && (element.style.opacity = '0'), stop: () => {}, end: 0.5 }
  },
  'a style that a script changes': (page) => {
    const element = add(page, 'div', 'width: 300px; height: 300px; background: #00f')
    return { step: (frame) => (element.style.transform = `translateX(${(frame % 10) * 20}px)`), stop: () => {} }
  },
  'a smooth scroll': (page) => {
    const list = add(page, 'div', 'width: 300px; height: 200px; overflow-y: auto')
    for (const color of ['#f00', '#0f0', '#00f', '#ff0']) {
      const row = page.document.createElement('div') as HTMLElement
      row.setAttribute('style', `height: 200px; background: ${color}`)
      list.append(row)
    }
    return {
      step: (frame) => frame === 4 && list.scrollTo({ top: 600, behavior: 'smooth' }),
      // With slow frames the scroll bar is still easy to see just before its end.
      stop: () => (Engine.max_fps = 10),
      release: () => (Engine.max_fps = 0),
      end: 1.5,
    }
  },
  'the caret of a text field': (page) => {
    const field = add(page, 'input', 'width: 40px; height: 300px; font-size: 200px; caret-color: #000') as HTMLInputElement
    field.focus()
    return { stop: () => field.blur(), least: 2 }
  },
  'a video call': (page) => {
    const texture = filled(COLORS[0])
    const image = Image.create_empty(16, 16, false, Image.Format.FORMAT_RGBA8)
    let count = 1
    let tell = (): void => {}
    const player: PlayingStream = {
      ready: Promise.resolve(), texture, width: 16, height: 16, duration: Infinity, position: 0,
      get frames() { return count },
      play: () => {}, stop: () => {}, set: () => {}, release: () => {},
    }
    page.document.platform = { playStream: (_stream, _end, onFrame) => ((tell = onFrame!), player) }
    const video = add(page, 'video', 'width: 300px; height: 300px') as HTMLVideoElement
    video.srcObject = { getTracks: () => [] }
    void video.play()
    return {
      step: (frame) => {
        image.fill(COLORS[Math.floor(frame / 4) % COLORS.length])
        texture.update(image)
        count++
        tell()
      },
      stop: () => {},
    }
  },
  'a control in a <godot-view>': (page) => {
    const control = new ColorRect()
    return { ...view(page, control), step: (frame) => (control.color = COLORS[Math.floor(frame / 4) % COLORS.length]) }
  },
  'a shader with TIME in a <godot-view>': (page) => {
    const control = new ColorRect()
    const material = new ShaderMaterial()
    material.shader = new Shader()
    material.shader.code = 'shader_type canvas_item;\nvoid fragment() { COLOR = vec4(fract(TIME * 4.0), 0.0, 0.0, 1.0); }'
    control.material = material
    return { ...view(page, control), stop: () => (control.visible = false) }
  },
  'an AnimatedTexture in a <godot-view>': (page) => {
    const control = new TextureRect()
    const texture = new AnimatedTexture()
    texture.frames = COLORS.length
    COLORS.forEach((color, index) => {
      texture.set_frame_texture(index, filled(color))
      texture.set_frame_duration(index, 0.05)
    })
    control.expand_mode = TextureRect.ExpandMode.EXPAND_IGNORE_SIZE
    control.texture = texture
    return { ...view(page, control), stop: () => (texture.pause = true), needsFrames: true }
  },
  'a video in a <godot-view>': (page) => {
    const player = new VideoStreamPlayer()
    const stream = new VideoStreamTheora()
    stream.file = 'res://video.ogv'
    player.stream = stream
    player.loop = true
    player.expand = true
    player.ready.connect(() => player.play())
    // Two of its pictures are nearly the same.
    return { ...view(page, player), stop: () => (player.paused = true), least: 2 }
  },
  'a SceneView': (page) => {
    const scene = new Node3D()
    const box = new MeshInstance3D()
    box.mesh = new BoxMesh()
    const camera = new Camera3D()
    camera.position = new Vector3(0, 0, 2)
    scene.add_child(box)
    scene.add_child(camera)
    const shown = new SceneView(scene)
    const element = add(page, 'godot-view', 'display: block; width: 400px; height: 300px') as GodotViewElement
    shown.attach(element)
    return {
      step: (frame) => (box.rotation = new Vector3(0, 0, frame / 10)),
      stop: () => (element.style.display = 'none'),
      release: () => shown.dispose(),
      end: 0.2,
    }
  },
}

const inBoth = (run: (mode: Mode<PageRoom>) => unknown): RuntimeCase[1] => inBothModes(() => new PageRoom(), run)

export default createSuite(() => [
  [
    'a long page is complete in its first picture, and what does not show costs no other one',
    inBoth(async ({ room, isLow }) => {
      const row = (index: number) => h('div', { class: 'row', style: `background: hsl(${index * 40} 80% 60%)` }, `Row ${index}`)
      const long = reactive({ rows: 0 })
      const page = await room.show(() => h('div', { class: 'list', style: 'width: 400px; height: 300px' }, Array.from({ length: long.rows }, (_, index) => row(index))))
      const { screen } = page
      const { control } = page.host
      const isLate = () => (control.call('take_stats') as Dictionary).get('late') === true
      // The signal comes when the picture is ready to be drawn.
      const waited: boolean[] = []
      const listener = new Callable(() => void waited.push(isLate()))
      control.connect('picture_changed', listener)
      long.rows = 200
      await frames(3)
      equal(waited.join(), 'true', 'whether rows wait for the picture')
      equal(isLate(), false, 'whether rows still wait')
      control.disconnect('picture_changed', listener)
      const first = pictureOf(screen)
      const drawings = screen.drawCount
      await frames(10)
      equal(screen.drawCount - drawings, 0, 'drawings after the first')
      const all = drawnByGodot()
      await frames(20)
      if (isLow) equal(drawnByGodot() - all, 0, 'frames of Godot')
      screen.redraw()
      await frames(3)
      equal(pictureOf(screen), first, 'the picture')
      const list = find(page, '.list')
      const seen = new Set([first])
      for (const top of [3000, 5700]) {
        list.scrollTop = top
        await frames(3)
        const picture = pictureOf(screen)
        assert(!seen.has(picture), `nothing new at ${top}`)
        seen.add(picture)
      }
    }),
  ],
  [
    'what moves in a page is drawn, and nothing is drawn after its end',
    inBoth(async ({ room, isLow }) => {
      const wrong: string[] = []
      for (const [name, make] of Object.entries(MOVING)) {
        const page = await room.show(null)
        const moving = make(page)
        const problem = await problemOf(page.screen, isLow, name, moving)
        if (problem) wrong.push(problem)
        moving.release?.()
        page.node.visible = false
        await frames(2)
      }
      equal(wrong, [], 'wrong')
    }),
  ],
  [
    'a still page costs nothing, and one change is there two frames later',
    inBoth(async ({ room, isLow }) => {
      const state = reactive({ text: 'one', color: '#ff0000' })
      const page = await room.show(() => h('div', { class: 'page', style: `height: 300px; background: ${state.color}` }, [h('p', { style: 'font-size: 90px; line-height: 100px' }, state.text)]))
      await frames(10)
      const { screen } = page
      const still = async (when: string): Promise<void> => {
        await frames(4)
        const [screens, all] = [screen.drawCount, drawnByGodot()]
        await frames(30)
        equal(screen.drawCount - screens, 0, `drawings ${when}`)
        if (isLow) equal(drawnByGodot() - all, 0, `frames of Godot ${when}`)
      }
      await still('at first')
      for (const change of [{ text: 'WWWW' }, { color: '#0000ff' }]) {
        const before = pictureOf(screen)
        Object.assign(state, change)
        await nextTick()
        await frames(3)
        const name = JSON.stringify(change)
        assert(pictureOf(screen) !== before, `${name} is not in the picture`)
        await still(`after ${name}`)
      }
    }),
  ],
])
