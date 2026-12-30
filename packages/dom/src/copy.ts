import type { Document } from './document.js'
import { copyText } from './env.js'
import { ClipboardEvent, DataTransfer, dispatch } from './events.js'
import { Menu } from './menu.js'
import { Element } from './tree.js'

/** Sends `copy`. True when a listener prevented it: then what it wrote into `clipboardData` goes to the clipboard, as in browsers. */
export function tellCopy(target: Element): boolean {
  const clipboardData = new DataTransfer()
  const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, composed: true, clipboardData })
  event.isTrusted = true
  if (dispatch(target, event)) return false
  const text = clipboardData.getData('text/plain')
  if (text) copyText(text)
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
      if (!tellCopy(start instanceof Element ? start : (start.parentElement ?? document.body))) copyText(selection.toString())
    },
  }, x, y)
}
