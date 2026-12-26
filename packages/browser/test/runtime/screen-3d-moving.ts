// What moves on a screen, for the suites that look at when a screen is drawn.
import type { Screen3D } from '@vue-godot/browser/screen-3d'
import { Engine, HashingContext, OS } from 'godot'
import { frames, type Room } from './screen-3d-world'
import type { RuntimeCase } from './suite-runner'

export interface Movement {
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

/** One text for each different picture of a screen. */
export function pictureOf(screen: Screen3D): string {
  const hash = new HashingContext()
  hash.start(HashingContext.HashType.HASH_MD5)
  hash.update(screen.texture.get_image().get_data())
  return hash.finish().hex_encode()
}

/** Whether a screen shows a movement, and rests after it: what is wrong, or `null`. */
export async function problemOf(
  screen: Screen3D,
  isLow: boolean,
  name: string,
  { step, stop, needsFrames, least = 3, end = 0.05 }: Movement,
): Promise<string | null> {
  const seen = new Set<string>()
  // Without a window the frames can be much shorter than on a screen.
  const [most, until] = isLow && needsFrames ? [20, 0] : [150, Date.now() + 1500]
  for (let frame = 0; (frame < most || Date.now() < until) && seen.size < least; frame++) {
    step?.(frame)
    await frames(1)
    if (frame % 4 === 3) seen.add(pictureOf(screen))
  }
  if (seen.size < least && !(isLow && needsFrames)) return `${name}: only ${seen.size} pictures`
  stop()
  await new Promise((resolve) => setTimeout(resolve, end * 1000))
  const before = screen.drawCount
  await frames(20)
  if (screen.drawCount !== before) return `${name}: drawn ${screen.drawCount - before} times after its end`
  const last = pictureOf(screen)
  screen.redraw()
  await frames(3)
  return pictureOf(screen) === last ? null : `${name}: the last picture is old`
}

export interface Mode<Place extends Room> {
  room: Place
  /** Godot draws nothing until something has changed. */
  isLow: boolean
}

/** Runs a test with and without the low processor mode of Godot. */
export const inBothModes =
  <Place extends Room>(enter: () => Place, run: (mode: Mode<Place>) => unknown): RuntimeCase[1] =>
  async () => {
    for (const isLow of [false, true]) {
      OS.low_processor_usage_mode = isLow
      await frames(2)
      const room = enter()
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

export const drawnByGodot = (): number => Number(Engine.get_frames_drawn())
