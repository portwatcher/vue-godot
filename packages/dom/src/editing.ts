import type { TextStep } from '@vue-godot/css'
import { copySelection, pastedData } from './copy.js'
import { clipboard, clipboardRefused, isApple } from './env.js'
import { ClipboardEvent, dispatch, InputEvent, KeyboardEvent } from './events.js'
import { Menu } from './menu.js'
import { nodeBehind, type Place, type Range, type Selection } from './selection.js'
import { type Element, type HTMLElement, type Node, Text } from './tree.js'

/**
 * What the user does in an element with `contenteditable`. The engine shows the caret and knows where a key moves it to. The document
 * is changed here, as a browser does it: after `beforeinput`, and with `input` behind it. An editor such as ProseMirror takes the keys
 * that it knows, and reads from a `MutationObserver` what was typed.
 */

/** The element with the focus of the text around `node`, as in the engine: null where the user cannot edit. */
export function editHost(node: Node | null): Element | null {
  let host: Element | null = null
  let up = node?.nodeType === 3 ? node.parentElement : (node as Element | null)
  for (; up?.getAttribute; up = up.parentElement) {
    const value = up.getAttribute('contenteditable')?.toLowerCase()
    if (value === 'false') break
    if (value === '' || value === 'true' || value === 'plaintext-only') host = up
  }
  return host
}

const selectionOf = (host: Element): Selection => host.ownerDocument.getSelection()
/** The selection, when it is in the editable element. */
function rangeIn(host: Element): Range | null {
  const selection = selectionOf(host)
  const range = selection.rangeCount ? selection.getRangeAt(0) : null
  return range && host.contains(range.startContainer) && host.contains(range.endContainer) ? range : null
}
const styleOf = (element: Element, name: string): string => element.ownerDocument._window.getComputedStyle(element).getPropertyValue(name)
const isBlock = (element: Element): boolean => !/^(|inline.*|contents|none)$/.test(styleOf(element, 'display'))
function blockOf(node: Node, host: Element): Element {
  let up = node.nodeType === 1 ? (node as Element) : node.parentElement
  while (up && up !== host && !isBlock(up)) up = up.parentElement
  return up ?? host
}
const isBreak = (node: Node | null): boolean => node?.nodeName === 'BR'
const SHOWS = 'br,img,video,audio,canvas,hr,input,button,select,textarea,svg,[contenteditable="false"]'
/** An empty block has no height, so it needs a line break. */
function keepOpen(block: Element): void {
  if (!block.textContent && !block.querySelector(SHOWS)) {
    let deepest = block
    while (deepest.firstElementChild) deepest = deepest.firstElementChild
    deepest.append(block.ownerDocument.createElement('br'))
  }
}

// ---------------------------------------------------------------- edits
/** Runs an edit between its two events, unless a listener prevents it. */
function edit(host: Element, inputType: string, data: string | null, act: () => void): void {
  const tell = (type: string): boolean => {
    const event = new InputEvent(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true, data, inputType, isComposing: inputType === 'insertCompositionText' })
    event.isTrusted = true
    return dispatch(host, event)
  }
  if (!tell('beforeinput') || !rangeIn(host)) return
  act()
  tell('input')
}

/** Removes what is between two places, and joins their paragraphs. Gives the place of the caret. */
function remove(host: Element, range: Range): Place {
  const [first, last] = [blockOf(range.startContainer, host), blockOf(range.endContainer, host)]
  const { startContainer, startOffset } = range
  range.deleteContents()
  if (first !== last && first.isConnected && last.isConnected && !last.contains(first)) {
    let at: Node | null = startContainer
    while (at && at !== first && at.parentNode !== first) at = at.parentNode
    const next = at === first ? (first.childNodes[startOffset] ?? null) : (at?.nextSibling ?? null)
    if (!last.textContent && isBreak(last.lastChild)) last.replaceChildren()
    for (const node of [...last.childNodes]) first.insertBefore(node, next)
    let empty: Element | null = last
    while (empty && empty !== host && empty !== first && !empty.firstChild) {
      const up: Element | null = empty.parentElement
      empty.remove()
      empty = up
    }
  }
  keepOpen(first)
  return [startContainer, startOffset]
}

function clear(host: Element): Place | null {
  const range = rangeIn(host)
  if (!range) return null
  const place: Place = range.collapsed ? [range.startContainer, range.startOffset] : remove(host, range)
  selectionOf(host).collapse(...place)
  return place
}

/** A space at the edge of a text does not show, unless the style keeps it. */
function visible(data: string, text: Text, at: number): string {
  if (data !== ' ' || !text.parentElement || !/^(normal|nowrap)$/.test(styleOf(text.parentElement, 'white-space'))) return data
  const [before, after] = [text.data[at - 1], text.data[at]]
  return !before || !after || before === ' ' || after === ' ' ? '\u00a0' : data
}

function write(host: Element, data: string): void {
  const place = clear(host)
  if (!place) return
  let [node, at] = place
  if (!(node instanceof Text)) {
    const [before, after] = [node.childNodes[at - 1], node.childNodes[at]]
    if (before instanceof Text) [node, at] = [before, before.length]
    else if (after instanceof Text) [node, at] = [after, 0]
    else {
      const text = host.ownerDocument.createTextNode('')
      node.insertBefore(text, after ?? null)
      ;[node, at] = [text, 0]
    }
  }
  const text = node as Text
  // The break held the empty paragraph open.
  const { nextSibling: after } = text
  if (!text.data && !text.previousSibling && isBreak(after) && !after!.nextSibling) after!.remove()
  text.insertData(at, visible(data, text, at))
  selectionOf(host).collapse(text, at + data.length)
}

function breakLine(host: Element): void {
  const place = clear(host)
  if (!place) return
  const br = host.ownerDocument.createElement('br')
  const range = host.ownerDocument.createRange()
  range.setStart(...place)
  range.insertNode(br)
  // The last break of a paragraph does not show a line.
  let next = nodeBehind(br)
  while (next instanceof Text && !next.data) next = nodeBehind(next)
  if (!next || !blockOf(br, host).contains(next)) br.after(host.ownerDocument.createElement('br'))
  selectionOf(host).collapse(br.parentNode, br.parentNode!.childNodes.indexOf(br) + 1)
}

function splitBlock(host: Element): void {
  const place = clear(host)
  if (!place) return
  const block = blockOf(place[0], host)
  if (block === host) return breakLine(host)
  const range = host.ownerDocument.createRange()
  range.setStart(...place)
  range.setEnd(block, block.childNodes.length)
  const next = block.cloneNode(false) as Element
  next.removeAttribute('id')
  next.append(range.extractContents())
  next.normalize()
  block.after(next)
  keepOpen(block)
  keepOpen(next)
  let first: Node = next
  while (first.firstChild && !isBreak(first.firstChild)) first = first.firstChild
  selectionOf(host).collapse(first, 0)
}

const DELETES: Record<string, { step: TextStep; forward: boolean }> = {
  deleteContentBackward: { step: 'letter', forward: false },
  deleteContentForward: { step: 'letter', forward: true },
  deleteWordBackward: { step: 'word', forward: false },
  deleteWordForward: { step: 'word', forward: true },
  deleteSoftLineBackward: { step: 'lineEdge', forward: false },
  deleteSoftLineForward: { step: 'lineEdge', forward: true },
}
function erase(host: Element, inputType: string): void {
  const selection = selectionOf(host)
  const { step, forward } = DELETES[inputType]
  edit(host, inputType, null, () => {
    if (selection.isCollapsed) selection._move('extend', step, forward)
    clear(host)
  })
}

function pasteText(host: Element, text: string): void {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  edit(host, 'insertFromPaste', text, () => lines.forEach((line, index) => {
    if (index) splitBlock(host)
    if (line) write(host, line)
  }))
}

// ----------------------------------------------------------------- keys
/** `keypress`, which editors still use. False when a listener did the work. */
function press(host: Element, key: string, event: KeyboardEvent): boolean {
  const charCode = key === 'Enter' ? 13 : key.codePointAt(0)!
  // A browser sends none for a sign outside of the first plane, for example an emoji.
  if (charCode > 0xffff) return true
  const { code, repeat, altKey, ctrlKey, metaKey, shiftKey } = event
  const pressed = new KeyboardEvent('keypress', { bubbles: true, cancelable: true, composed: true, key, code, repeat, charCode, altKey, ctrlKey, metaKey, shiftKey })
  pressed.isTrusted = true
  return dispatch(host, pressed)
}

/** The keys of the system. True when the engine and the app must not use the key. */
export function editKey(host: Element, key: string, event: KeyboardEvent): boolean {
  const apple = isApple()
  const { altKey, ctrlKey, metaKey, shiftKey } = event
  const command = apple ? metaKey : ctrlKey
  const byWord = apple ? altKey : ctrlKey
  const forward = /^(ArrowRight|ArrowDown|End|Delete)$/.test(key)
  const selection = selectionOf(host)
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      if (!shiftKey && !command && !byWord && !selection.isCollapsed) forward ? selection.collapseToEnd() : selection.collapseToStart()
      else selection._move(shiftKey ? 'extend' : 'move', apple && command ? 'lineEdge' : byWord ? 'word' : 'letter', forward)
      return true
    case 'ArrowUp':
    case 'ArrowDown':
      selection._move(shiftKey ? 'extend' : 'move', apple && command ? 'end' : 'line', forward)
      return true
    case 'Home':
    case 'End':
      selection._move(shiftKey ? 'extend' : 'move', command ? 'end' : 'lineEdge', forward)
      return true
    case 'Backspace':
    case 'Delete':
      erase(host, `delete${apple && command ? 'SoftLine' : byWord ? 'Word' : 'Content'}${forward ? 'Forward' : 'Backward'}`)
      return true
    case 'Enter':
      if (!press(host, key, event)) return true
      if (shiftKey || host.getAttribute('contenteditable') === 'plaintext-only') edit(host, 'insertLineBreak', null, () => breakLine(host))
      else edit(host, 'insertParagraph', null, () => splitBlock(host))
      return true
  }
  if ([...key].length !== 1) return false
  if (command && !altKey) {
    const act = { a: () => selection.selectAllChildren(host), c: () => copy(host), x: () => cut(host), v: () => void paste(host) }[key.toLowerCase()]
    act?.()
    return act !== undefined
  }
  // Ctrl with Alt is AltGr.
  if (metaKey || (ctrlKey && !altKey)) return false
  if (press(host, key, event)) edit(host, 'insertText', key, () => write(host, key))
  return true
}

/** The text that the system composes, for example Pinyin, stands in the document in front of the caret. */
let composed = ''
export function compose(host: Element, data: string): void {
  if (data === composed) return
  const old = composed
  edit(host, 'insertCompositionText', data, () => {
    const range = rangeIn(host)
    if (range?.collapsed && old) {
      const { startContainer: text, startOffset: at } = range
      // An editor can have changed the text meanwhile.
      if (text instanceof Text && text.data.slice(0, at).endsWith(old)) {
        range.setStart(text, at - old.length)
        range.deleteContents()
        selectionOf(host).collapse(text, at - old.length)
      }
    }
    composed = data
    if (data) write(host, data)
  })
}
export function startComposition(): void {
  composed = ''
}

// ------------------------------------------------------------ clipboard
const at = (host: Element): Element => {
  const node = selectionOf(host).anchorNode
  return node && host.contains(node) ? (node.nodeType === 1 ? (node as Element) : node.parentElement!) : host
}
const copy = (host: Element): void => void copySelection(at(host), 'copy')
function cut(host: Element): void {
  if (!selectionOf(host).isCollapsed && copySelection(at(host), 'cut')) edit(host, 'deleteByCut', null, () => clear(host))
}
async function paste(host: Element): Promise<void> {
  const text = await clipboard()?.readText().catch(clipboardRefused)
  if (text === undefined || !host.isConnected || !text) return
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: pastedData(text) })
  event.isTrusted = true
  if (dispatch(at(host), event)) pasteText(host, text)
}

export function openEditMenu(host: Element, x: number, y: number): void {
  const document = host.ownerDocument
  const selection = selectionOf(host)
  // The right button has set the caret. A finger that rests does not.
  if (document.activeElement !== host) (host as HTMLElement).focus({ preventScroll: true })
  if (selection.isCollapsed) {
    const place = selection._placeAt(x, y)
    if (place && host.contains(place[0])) selection.collapse(...place)
  }
  const board = clipboard()
  const chosen = !selection.isCollapsed && rangeIn(host) !== null
  new Menu(document.body, {
    cut: board && chosen ? () => cut(host) : null,
    copy: board && chosen ? () => copy(host) : null,
    paste: board ? () => void paste(host) : null,
    selectAll: () => selection.selectAllChildren(host),
  }, x, y)
}
