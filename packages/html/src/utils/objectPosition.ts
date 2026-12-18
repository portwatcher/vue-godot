/**
 * CSS `object-position` for `objectFit: 'cover'`.
 *
 * Godot's `TextureRect` always centres a covered texture. To keep another
 * part of the image in view (the top of a portrait), `<Img>` shows a region of
 * the texture through an `AtlasTexture`; this module parses the position and
 * computes that region.
 */

/** Where the visible part sits in the image: 0 = left/top edge, 1 = right/bottom edge. */
export interface ObjectPosition {
  x: number
  y: number
}

/** A rectangle in texture pixels. */
export interface TextureRegion {
  x: number
  y: number
  width: number
  height: number
}

const HORIZONTAL: Readonly<Record<string, number>> = {
  left: 0,
  center: 0.5,
  right: 1,
}
const VERTICAL: Readonly<Record<string, number>> = {
  top: 0,
  center: 0.5,
  bottom: 1,
}

const hasHorizontal = (key: string): boolean =>
  Object.prototype.hasOwnProperty.call(HORIZONTAL, key)
const hasVertical = (key: string): boolean =>
  Object.prototype.hasOwnProperty.call(VERTICAL, key)

function percentage(token: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)%$/.exec(token)
  if (!match) return null
  return Math.min(1, Math.max(0, Number(match[1]) / 100))
}

/**
 * Parse `object-position` keywords and percentages: `top`, `center top`,
 * `left bottom`, `50% 0%`, `25%` (horizontal, vertical centred). Lengths
 * (`10px`) and edge offsets (`right 10% top 5%`) are not supported and give
 * `null`.
 */
export function parseObjectPosition(value: string): ObjectPosition | null {
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0 || tokens.length > 2) return null

  if (tokens.length === 1) {
    const [token] = tokens
    if (hasVertical(token) && !hasHorizontal(token)) {
      return { x: 0.5, y: VERTICAL[token] }
    }
    if (hasHorizontal(token)) return { x: HORIZONTAL[token], y: 0.5 }
    const x = percentage(token)
    return x == null ? null : { x, y: 0.5 }
  }

  let [first, second] = tokens
  // Keywords may come in either order: `top left` is `left top`.
  if (
    (first === 'top' || first === 'bottom') ||
    (second === 'left' || second === 'right')
  ) {
    ;[first, second] = [second, first]
  }
  const x = hasHorizontal(first) ? HORIZONTAL[first] : percentage(first)
  const y = hasVertical(second) ? VERTICAL[second] : percentage(second)
  return x == null || y == null ? null : { x, y }
}

/**
 * The part of a `texture`-sized image that `objectFit: 'cover'` shows in a
 * `box`, placed by `position`. `null` while a size is unknown or zero.
 */
export function coverRegion(
  texture: { width: number; height: number },
  box: { width: number; height: number },
  position: ObjectPosition,
): TextureRegion | null {
  if (
    !(texture.width > 0 && texture.height > 0 && box.width > 0 && box.height > 0)
  ) {
    return null
  }
  const scale = Math.max(box.width / texture.width, box.height / texture.height)
  const width = Math.min(texture.width, box.width / scale)
  const height = Math.min(texture.height, box.height / scale)
  return {
    x: (texture.width - width) * position.x,
    y: (texture.height - height) * position.y,
    width,
    height,
  }
}
