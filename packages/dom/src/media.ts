import type { Environment } from '@vue-godot/css'

/** Evaluates `matchMedia` queries: sizes, orientation, theme, motion and pointer. Others never match. */
export function matchesMedia(query: string, environment: Environment): boolean {
  return query.split(',').some((part) => {
    const text = part.trim().toLowerCase()
    if (!text || text === 'all') return true
    const negated = text.startsWith('not ')
    const result = text
      .replace(/^(?:not|only)\s+/, '')
      .split(/\s+and\s+/)
      .every((term) => (term.startsWith('(') ? feature(term.slice(1, -1).trim(), environment) : term === 'screen' || term === 'all'))
    return result !== negated
  })
}

/** A CSS length in pixels: numbers with a unit and `calc()` of sums. NaN for everything else. */
export function pixels(text: string, environment?: Environment): number {
  const units: Record<string, number> = {
    '': 1, px: 1, em: 16, rem: 16, vw: (environment?.width ?? NaN) / 100, vh: (environment?.height ?? NaN) / 100,
  }
  const inner = /^calc\((.*)\)$/.exec(text.trim())?.[1] ?? text.trim()
  return inner.split(/\s+(?=[+-]\s)/).reduce((sum, term) => {
    const match = /^([+-]?)\s*([\d.]+)([a-z]*)$/.exec(term.trim())
    return match && match[3] in units ? sum + (match[1] === '-' ? -1 : 1) * Number(match[2]) * units[match[3]] : NaN
  }, 0)
}

function feature(text: string, env: Environment): boolean {
  const range = /^(width|height)\s*(<=|>=|<|>|=)\s*(.+)$/.exec(text)
  if (range) return compare(range[1] === 'width' ? env.width : env.height, range[2], pixels(range[3]))
  const [name, value = ''] = text.split(':').map((part) => part.trim())
  switch (name) {
    case 'min-width':
      return env.width >= pixels(value)
    case 'max-width':
      return env.width <= pixels(value)
    case 'min-height':
      return env.height >= pixels(value)
    case 'max-height':
      return env.height <= pixels(value)
    case 'orientation':
      return value === (env.height >= env.width ? 'portrait' : 'landscape')
    case 'prefers-color-scheme':
      return value === (env.dark ? 'dark' : 'light')
    case 'prefers-reduced-motion':
      return value === 'no-preference' ? !env.reducedMotion : env.reducedMotion
    case 'hover':
    case 'any-hover':
      return value === 'none' ? !env.hover : env.hover
    case 'pointer':
    case 'any-pointer':
      return value === '' || value === (env.hover ? 'fine' : 'coarse')
    default:
      return false
  }
}

function compare(actual: number, operator: string, wanted: number): boolean {
  switch (operator) {
    case '<=':
      return actual <= wanted
    case '>=':
      return actual >= wanted
    case '<':
      return actual < wanted
    case '>':
      return actual > wanted
    default:
      return actual === wanted
  }
}
