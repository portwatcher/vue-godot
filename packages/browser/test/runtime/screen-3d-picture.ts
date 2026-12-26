// What a camera sees of a screen. It needs a renderer: `node scripts/smoke-screen-3d-picture.mjs`.
import { Screen3D } from '@vue-godot/browser/screen-3d'
import {
  Callable,
  Color,
  ColorRect,
  DirectionalLight3D,
  Environment,
  Label,
  OS,
  OptionButton,
  RenderingServer,
  Vector2,
  Vector3,
  WorldEnvironment,
  type Image,
} from 'godot'
import '@vue-godot/browser/register'
import { assert, equal, near, Room, root } from './screen-3d-world'
import { createSuite, type RuntimeCase } from './suite-runner'

const drawn = (): Promise<void> =>
  new Promise((resolve) => {
    const callback = new Callable(() => {
      RenderingServer.frame_post_draw.disconnect(callback)
      resolve()
    })
    RenderingServer.frame_post_draw.connect(callback)
  })

async function picture(frames = 1): Promise<Image> {
  for (let frame = 0; frame < frames; frame++) await drawn()
  return root().get_texture().get_image()
}

function save(image: Image, name: string): void {
  const directory = OS.get_environment('PICTURES')
  if (directory) image.save_png(`${directory}/${OS.get_environment('RENDERER')}-${name}.png`)
}

function plate(color: Color, x: number, y: number, width: number, height: number): ColorRect {
  const rect = new ColorRect()
  rect.color = color
  rect.position = new Vector2(x, y)
  rect.size = new Vector2(width, height)
  return rect
}

/** A room that would change each color: a strong light, fog and a blue sky. */
function addWeather(room: Room): void {
  const light = new DirectionalLight3D()
  light.light_energy = 4
  light.rotation = new Vector3(-0.6, 0.4, 0)
  room.node.add_child(light)
  const environment = new Environment()
  environment.background_mode = Environment.BGMode.BG_COLOR
  environment.background_color = new Color(0, 0, 1, 1)
  environment.ambient_light_source = Environment.AmbientSource.AMBIENT_SOURCE_COLOR
  environment.ambient_light_color = new Color(1, 0.2, 0.2, 1)
  environment.fog_enabled = true
  environment.fog_density = 0.4
  environment.fog_sky_affect = 0
  const world = new WorldEnvironment()
  world.environment = environment
  room.node.add_child(world)
}

const bytes = ({ r, g, b }: Color): number[] => [r, g, b].map((part) => Math.round(part * 255))

const inRoom =
  (run: (room: Room) => unknown): RuntimeCase[1] =>
  async () => {
    await drawn()
    const room = new Room()
    try {
      return await run(room)
    } finally {
      await room.close()
    }
  }

const COLORS = [
  [255, 255, 255],
  [0, 0, 0],
  [128, 128, 128],
  [30, 41, 59],
  [220, 38, 38],
  [22, 163, 74],
  [59, 130, 246],
  [250, 204, 21],
]

export default createSuite(() => [
  [
    'the colors are the same as in a window',
    inRoom(async (room) => {
      addWeather(room)
      const screen = room.add(new Screen3D({ resolution: [800, 400], width: 2 }))
      COLORS.forEach(([r, g, b], index) => {
        const color = new Color(r / 255, g / 255, b / 255, 1)
        screen.viewport.add_child(plate(color, index * 100, 0, 100, 400))
      })
      // The first frame already has the content.
      const image = await picture()
      save(image, 'colors')
      let most = 0
      COLORS.forEach((color, index) => {
        const { x, y } = room.spot(screen, index * 100 + 50, 200)
        const seen = bytes(image.get_pixel(Math.round(x), Math.round(y)))
        seen.forEach((part, channel) => (most = Math.max(most, Math.abs(part - color[channel]))))
        for (const [channel, part] of seen.entries()) near(part, color[channel], `color ${color}, ${seen}`, 4)
      })
      return `at most ${most} of 255 away`
    }),
  ],
  [
    'a transparent screen shows the room and mixes with it',
    inRoom(async (room) => {
      addWeather(room)
      const screen = room.add(new Screen3D({ resolution: [800, 400], width: 2, transparent: true }))
      screen.viewport.add_child(plate(new Color(1, 1, 1, 1), 0, 0, 200, 400))
      screen.viewport.add_child(plate(new Color(1, 0, 0, 0.5), 200, 0, 200, 400))
      const image = await picture(2)
      save(image, 'transparent')
      const at = (x: number): number[] => {
        const spot = room.spot(screen, x, 200)
        return bytes(image.get_pixel(Math.round(spot.x), Math.round(spot.y)))
      }
      const [plain, half, empty] = [at(100), at(300), at(600)]
      for (const part of plain) near(part, 255, `white: ${plain}`, 3)
      near(empty[2], 255, `the room: ${empty}`, 3)
      near(empty[0], 0, `the room: ${empty}`, 3)
      assert(half[0] > 100 && half[2] > 100 && half[1] < 5, `half red: ${half}`)
      return `half red on blue: ${half}`
    }),
  ],
  [
    'a far screen is even and does not flicker',
    inRoom(async (room) => {
      const screen = room.add(new Screen3D({ resolution: [1280, 720], width: 1.6 }))
      for (let x = 0; x < 640; x++) {
        screen.viewport.add_child(plate(new Color(1, 1, 1, 1), x * 2, 0, 1, 720))
      }
      const report: string[] = []
      for (const distance of [2, 4, 8, 16]) {
        const values: number[] = []
        for (const shift of [0, 0.0013, 0.0027]) {
          room.camera.position = new Vector3(shift * distance, 0, distance)
          const image = await picture(2)
          if (shift === 0) save(image, `far-${distance}`)
          const left = room.spot(screen, 200, 360)
          const right = room.spot(screen, 1080, 360)
          for (let x = Math.ceil(left.x); x < right.x; x++) values.push(image.get_pixel(x, Math.round(left.y)).g)
        }
        const range = Math.max(...values) - Math.min(...values)
        const pixels = 1280 / (room.spot(screen, 1279, 360).x - room.spot(screen, 0, 360).x)
        report.push(`${pixels.toFixed(1)}x smaller: ${Math.min(...values).toFixed(2)}..${Math.max(...values).toFixed(2)}`)
        if (pixels > 3) assert(range < 0.3, report.join(', '))
      }
      return report.join(', ')
    }),
  ],
  [
    'text and an open list are sharp and in their screen',
    inRoom(async (room) => {
      const screen = room.add(new Screen3D({ resolution: [800, 400], width: 2, pixelRatio: 2 }))
      screen.viewport.add_child(plate(new Color(0.1, 0.12, 0.2, 1), 0, 0, 800, 400))
      const label = new Label()
      label.text = 'Screen in the room'
      label.position = new Vector2(40, 30)
      const select = new OptionButton()
      for (const name of ['one', 'two', 'three']) select.add_item(name)
      select.position = new Vector2(40, 80)
      screen.viewport.add_child(label)
      screen.viewport.add_child(select)
      await picture(2)
      room.click(room.spot(screen, 60, 95))
      const image = await picture(3)
      save(image, 'list')
      equal(Number(screen.viewport.get_embedded_subwindows().size()), 1, 'the list')
      const popup = select.get_popup()
      const inside = room.spot(screen, popup.position.x + 4, popup.position.y + popup.size.y / 2)
      const color = bytes(image.get_pixel(Math.round(inside.x), Math.round(inside.y)))
      assert(color[2] !== bytes(new Color(0.1, 0.12, 0.2, 1))[2], `no list in the picture: ${color}`)
    }),
  ],
  [
    'a still screen costs no drawing, and a hidden one shows its latest state at once',
    inRoom(async (room) => {
      const screen = room.add(new Screen3D({ resolution: [400, 200], width: 2 }))
      const content = plate(new Color(1, 0, 0, 1), 0, 0, 400, 200)
      screen.viewport.add_child(content)
      await picture(3)
      const before = screen.drawCount
      await picture(30)
      equal(screen.drawCount - before, 0, 'drawings in 30 frames')
      room.camera.rotation = new Vector3(0, Math.PI, 0)
      await picture(4)
      const unseen = screen.drawCount
      for (const green of [0.2, 0.5, 1]) {
        content.color = new Color(0, green, 0, 1)
        await picture(1)
      }
      equal(screen.drawCount, unseen, 'drawings behind the camera')
      room.camera.rotation = new Vector3(0, 0, 0)
      const image = await picture(1)
      save(image, 'back')
      const middle = room.spot(screen, 200, 100)
      const seen = bytes(image.get_pixel(Math.round(middle.x), Math.round(middle.y)))
      near(seen[1], 255, `the first frame in view: ${seen}`, 3)
      near(seen[0], 0, `the first frame in view: ${seen}`, 3)
    }),
  ],
])
