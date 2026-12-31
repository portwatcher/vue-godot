import type { Document } from './document.js'
import { copyText } from './env.js'
import { ClipboardEvent, DataTransfer, dispatch } from './events.js'
import { serializeNode } from './html.js'
import { Menu } from './menu.js'
import { Element } from './tree.js'

/** The clipboard of Godot has only text. A paste of the same text gets back the HTML that this app copied with it. */
let copied = { text: '', html: '' }

function put(text: string, html: string): void {
  if (!text) return
  copied = { text, html }
  copyText(text)
}
const oneBreak = (text: string): string => text.replace(/\r\n?/g, '\n')
export function pastedData(text: string): DataTransfer {
  const data = new DataTransfer()
  data.setData('text/plain', text)
  if (copied.html && oneBreak(copied.text) === oneBreak(text)) data.setData('text/html', copied.html)
  return data
}

/**
 * Sends `copy` or `cut`. True when a listener prevented it: then what it wrote into `clipboardData` goes to the clipboard, as in
 * browsers.
 */
export function tellCopy(target: Element, type: 'copy' | 'cut' = 'copy'): boolean {
  const clipboardData = new DataTransfer()
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true, clipboardData })
  event.isTrusted = true
  if (dispatch(target, event)) return false
  put(clipboardData.getData('text/plain'), clipboardData.getData('text/html'))
  return true
}

/** Copies what is selected. False when a listener did it. */
export function copySelection(target: Element, type: 'copy' | 'cut'): boolean {
  if (tellCopy(target, type)) return false
  const selection = target.ownerDocument.getSelection()
  if (!selection.isCollapsed) put(selection.toString(), serializeNode(selection.getRangeAt(0).cloneContents()))
  return true
}

/** The menu of the right button on text of the page that is selected. */
export function openPageMenu(target: Element, x: number, y: number): void {
  const document: Document = target.ownerDocument
  const selection = document.getSelection()
  // The engine has taken a selection away that is not below the mouse. It does not where nothing can be selected.
  if (selection.isCollapsed || !selection.containsNode(target, true)) return
  new Menu(document.body, {
    copy: () => {
      const { startContainer: start } = selection.getRangeAt(0)
      copySelection(start instanceof Element ? start : (start.parentElement ?? document.body), 'copy')
    },
  }, x, y)
}
