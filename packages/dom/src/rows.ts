import type { KeyboardEvent } from './events.js'
import { Element, type HTMLElement } from './tree.js'

/** A new word starts after this time without a key. The value of Chrome. */
const WORD_MS = 1000

/** Finds an entry by its first letters, as a list of a browser does. */
export class TypeAhead {
  private word = ''
  private last = 0

  /** Whether a space belongs to the word. */
  get active(): boolean {
    return this.word !== '' && Date.now() - this.last < WORD_MS
  }
  /** The entry to go to from `at`, or -1. */
  find(labels: readonly string[], at: number, letter: string): number {
    if (!this.active) this.word = ''
    this.last = Date.now()
    this.word += letter.toLowerCase()
    // The same letter again goes to the next entry with it.
    const same = [...this.word].every((entry) => entry === this.word[0])
    const wanted = same ? this.word[0] : this.word
    const start = same ? at + 1 : Math.max(at, 0)
    for (let step = 0; step < labels.length; step++) {
      const index = (start + step) % labels.length
      if (labels[index].trimStart().toLowerCase().startsWith(wanted)) return index
    }
    return -1
  }
}

/** Where a key goes in a list, or null when it is no key for that. */
export function stepTo(key: string, at: number, count: number, page: number): number | null {
  const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? count - 1 : at - 1, Home: 0, End: count - 1, PageDown: at + page, PageUp: at - page }[key]
  return next === undefined ? null : Math.max(0, Math.min(count - 1, next))
}
/** A key that writes a letter. */
export function isLetter(event: KeyboardEvent): boolean {
  return [...event.key].length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
}

/** Arrow keys, Home, End, Page keys and first letters move the focus between the rows of an overlay. */
export function moveByKeys(root: HTMLElement, rows: readonly HTMLElement[], go: (row: HTMLElement) => void): void {
  const words = new TypeAhead()
  root.addEventListener('keydown', (event) => {
    const pressed = event as KeyboardEvent
    const { key } = pressed
    const list = rows.filter((row) => !row.hasAttribute('disabled'))
    const at = list.findIndex((row) => row === event.target)
    const page = Math.max(1, Math.floor(root.clientHeight / (rows[0]?.offsetHeight || 1)) - 1)
    let next = pressed.altKey ? null : stepTo(key, at, list.length, page)
    if (next === null && isLetter(pressed) && (key !== ' ' || words.active)) next = words.find(list.map((row) => row.textContent ?? ''), at, key)
    if (next === null) return
    event.preventDefault()
    if (list[next]) go(list[next])
  })
}

const MARKED = 'rgba(128, 128, 128, 0.25)'

/**
 * Rows for a mouse: one of them is marked, and the mouse and the keys move the mark. The mark is the focus.
 * Returns the function that marks one.
 */
export function markRows(root: HTMLElement, rows: readonly HTMLElement[]): (row: HTMLElement) => void {
  let marked: HTMLElement | null = null
  const mark = (row: HTMLElement): void => {
    if (marked === row) return
    marked?.style.removeProperty('background')
    marked = row
    row.style.setProperty('background', MARKED)
    row.focus({ preventScroll: true })
  }
  const go = (row: HTMLElement): void => {
    mark(row)
    row.scrollIntoView({ block: 'nearest' })
  }
  moveByKeys(root, rows, go)
  // Not `pointerover`, which also comes when the list scrolls below a mouse that rests.
  root.addEventListener('pointermove', (event) => {
    const row = event.target instanceof Element ? (event.target.closest('button') as HTMLElement | null) : null
    if (row && rows.includes(row) && !row.hasAttribute('disabled')) mark(row)
  })
  return go
}
