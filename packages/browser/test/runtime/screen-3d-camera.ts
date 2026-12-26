// What a camera sees, for the suites that need a renderer.
import {
  Callable,
  Color,
  DirectionalLight3D,
  Environment,
  OS,
  RenderingServer,
  Vector3,
  WorldEnvironment,
  type Image,
} from 'godot'
import { root, type Room } from './screen-3d-world'

export const drawn = (): Promise<void> =>
  new Promise((resolve) => {
    const callback = new Callable(() => {
      RenderingServer.frame_post_draw.disconnect(callback)
      resolve()
    })
    RenderingServer.frame_post_draw.connect(callback)
  })

export async function picture(frames = 1): Promise<Image> {
  for (let frame = 0; frame < frames; frame++) await drawn()
  return root().get_texture().get_image()
}

export function save(image: Image, name: string): void {
  const directory = OS.get_environment('PICTURES')
  if (directory) image.save_png(`${directory}/${OS.get_environment('RENDERER')}-${name}.png`)
}

/** A room that would change each color: a strong light, fog and a blue sky. */
export function addWeather(room: Room): void {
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

export const bytes = ({ r, g, b }: Color): number[] => [r, g, b].map((part) => Math.round(part * 255))

export const COLORS = [
  [255, 255, 255],
  [0, 0, 0],
  [128, 128, 128],
  [30, 41, 59],
  [220, 38, 38],
  [22, 163, 74],
  [59, 130, 246],
  [250, 204, 21],
]
