import { Callable, type LineEdit, type TextEdit } from 'godot'

/** A node with a text that a person types. */
export type TextField = LineEdit | TextEdit

export function isTextField(el: object): el is TextField {
  return 'text' in el && 'has_ime_text' in el
}

interface FieldState {
  /** The last text that the field reported or got. When the field has another one, its report is on the way. */
  known: string | null
  /** A text of the app that is not written yet. */
  waiting: (() => void) | null
}

const states = new WeakMap<TextField, FieldState>()

function stateOf(el: TextField): FieldState {
  let state = states.get(el)
  if (!state) states.set(el, (state = { known: null, waiting: null }))
  return state
}

/** For each `text_changed`, before the app gets it. A TextEdit sends no text. */
export function noteReportedText(el: TextField, text?: unknown): void {
  const state = stateOf(el)
  state.known = typeof text === 'string' ? text : el.text
  state.waiting = null
}

/** `Object.ConnectFlags.CONNECT_ONE_SHOT` */
const ONE_SHOT = 4
/** Godot takes the last place of a line for a larger number. */
const END = 1e9
/** Godot counts characters, and JavaScript UTF-16 units. */
const lengthOf = (text: string): number => [...text].length

/** Godot moves the caret and the view of a field to the start with each text. */
function keepCaret(el: TextField, write: () => void): void {
  if (!el.has_focus()) {
    write()
  } else if ('caret_column' in el) {
    const { caret_column: column, text } = el
    write()
    el.caret_column = column >= lengthOf(text) ? END : column
  } else {
    const line = el.get_caret_line()
    const column = el.get_caret_column()
    const isAtEnd =
      line === el.get_line_count() - 1 && column >= lengthOf(el.get_line(line))
    const { scroll_vertical: top, scroll_horizontal: left } = el
    write()
    el.set_caret_line(isAtEnd ? END : line, false)
    el.set_caret_column(isAtEnd ? END : column, false)
    el.scroll_vertical = top
    el.scroll_horizontal = left
  }
}

/** Runs `write` after the composition of the keyboard, unless the field reports a text until then. */
function afterTyping(el: TextField, state: FieldState, write: () => void): void {
  state.waiting = write
  let isOver = false
  const look = (): void => {
    if (state.waiting !== write) return
    const isTyping = el.is_inside_tree() && el.has_ime_text()
    if (isOver && !isTyping) {
      state.waiting = null
      write()
    } else {
      // The report can come a moment later than the end of the composition.
      isOver = !isTyping
      eachFrame()
    }
  }
  const tree = el.get_tree()
  const eachFrame = (): void => {
    tree.connect('process_frame', Callable.create(el, look), ONE_SHOT)
  }
  eachFrame()
}

/**
 * Gives a field a text of the app, and disturbs nobody who types in it.
 *
 * An update of the app comes a frame after the key. With `v-model` it brings
 * back what the field had reported, and the field may have more letters by then.
 * So that text is not written. Another text waits for the report of those
 * letters, and then the app decides anew.
 */
export function setFieldText(
  el: TextField,
  value: unknown,
  write: (text: string) => void,
): void {
  const text = value == null ? '' : String(value)
  const state = stateOf(el)
  state.waiting = null
  if (text === state.known) return
  const shown = el.text
  if (text === shown) {
    state.known = text
    return
  }
  const writeText = (): void => {
    keepCaret(el, () => write(text))
    // A LineEdit can cut it.
    state.known = el.text
  }
  const hasReport = state.known !== null && shown !== state.known
  if (el.is_inside_tree() && (hasReport || el.has_ime_text())) {
    afterTyping(el, state, writeText)
  } else {
    writeText()
  }
}
