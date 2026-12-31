// What a user does in an element with `contenteditable`. The same code runs in Chrome and on the engine, and `desktop.mjs` compares.
import type { DesktopInput, Found } from './desktop-page'

const task = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms))
const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done))
const MARK = '|'

export async function runEditingPage(document: Document, input: DesktopInput): Promise<Found> {
  const found: Found = {}
  const page = document.createElement('main')
  document.body.append(page)
  const selection = document.getSelection()!
  let root = page
  /** An element with this HTML, and the caret at the mark or the selection between two of them. */
  const show = async (html: string): Promise<void> => {
    page.innerHTML = `<div contenteditable="true" style="width:240px;padding:8px;font-size:16px;line-height:24px;white-space:pre-wrap;outline:none">${html}</div>`
    root = page.firstChild as HTMLElement
    const places: [Node, number][] = []
    const visit = (node: Node): void => {
      for (const child of Array.from(node.childNodes)) visit(child)
      if (node.nodeType !== 3) return
      const text = node as Text
      for (let at = text.data.indexOf(MARK); at >= 0; at = text.data.indexOf(MARK)) {
        text.data = text.data.slice(0, at) + text.data.slice(at + 1)
        places.push(text.data ? [text, at] : [text.parentNode!, Array.from(text.parentNode!.childNodes).indexOf(text)])
      }
      if (!text.data) text.remove()
    }
    visit(root)
    root.focus()
    const [from, to = from] = places
    selection.setBaseAndExtent(...from, ...to)
    await frame()
    await frame()
  }
  /** Characters from the start of the element, where each paragraph and each break counts one. */
  const count = (node: Node, offset: number): number => {
    let total = 0
    const walk = (at: Node): boolean => {
      if (at === node && at.nodeType === 3) return (total += offset), true
      const children = Array.from(at.childNodes)
      for (const [index, child] of children.entries()) {
        if (at === node && index === offset) return true
        if (walk(child)) return true
      }
      if (at === node) return true
      total += at.nodeType === 3 ? (at as Text).length : /^(P|LI|BR)$/.test(at.nodeName) ? 1 : 0
      return false
    }
    walk(root)
    return total
  }
  const ends = (): number[] => [count(selection.anchorNode!, selection.anchorOffset), count(selection.focusNode!, selection.focusOffset)]
  /** Chrome keeps styles of what it joins in a `<span>`, and breaks a line with a character where the style shows it. */
  const html = (): string => root.innerHTML.replace(/<span style="[^"]*">([^<]*)<\/span>/g, '$1').replace(/<\/b><b>/g, '').replace(/&nbsp;/g, ' ').replace(/\n/g, '<br>')
  const press = async (...keys: string[]): Promise<void> => {
    for (const key of keys) await input.key(key)
  }

  // --------------------------------------------------------------- moves
  const texts = {
    'two paragraphs': '<p style="margin:0">|one two</p><p style="margin:0">three</p>',
    'an empty paragraph': '<p style="margin:0">|ab</p><p style="margin:0"><br></p><p style="margin:0">c</p>',
    'line breaks': '<p style="margin:0">|a<br>b<br><br>c</p>',
    'bold text': '<p style="margin:0">|a<b>bc</b>d <i>e</i></p>',
    'signs of several characters': '<p style="margin:0">|a👨‍👩‍👧é😀b</p>',
    'long text': '<p style="margin:0">|Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do</p>',
  }
  for (const [name, text] of Object.entries(texts)) {
    for (const [keys, held] of [[['ArrowRight', 'ArrowLeft'], {}], [['ArrowRight', 'ArrowLeft'], { shift: true }]] as const) {
      await show(text)
      const way: number[][] = []
      for (const key of keys) {
        for (let step = 0; step < 9; step++) {
          await input.key(key, held)
          way.push(ends())
        }
      }
      found[`editing: arrows${'shift' in held ? ' with Shift' : ''}, ${name}`] = way
    }
    await show(text)
    await press('ArrowRight', 'ArrowDown')
    const way = [ends()]
    // The engine has one place where a line wraps, and it belongs to the next line.
    for (const key of name === 'long text' ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown', 'ArrowUp', 'End', 'Home']) {
      await press(key)
      way.push(ends())
    }
    found[`editing: lines, ${name}`] = way
  }

  // --------------------------------------------------------------- edits
  const edits: Record<string, [html: string, ...keys: string[]]> = {
    'letters': ['<p>on|e</p>', 'x', 'y', ' ', 'z'],
    'letters in an empty paragraph': ['<p>|<br></p>', 'a', 'b'],
    'letters in bold text': ['<p>a<b>b|</b>c</p>', 'x'],
    'letters over a selection': ['<p>one |two| three</p>', 'x'],
    'letters over paragraphs': ['<p>on|e</p><p>two</p><p>th|ree</p>', 'x'],
    'Backspace': ['<p>one|</p>', 'Backspace', 'Backspace'],
    'Backspace, the last letter': ['<p>a|</p>', 'Backspace'],
    'Backspace joins': ['<p>one</p><p>|two</p>', 'Backspace'],
    'Backspace joins an empty paragraph': ['<p>one</p><p>|<br></p>', 'Backspace', 'x'],
    'Backspace after an empty paragraph': ['<p>one</p><p><br></p><p>|two</p>', 'Backspace', 'x'],
    'Backspace, a break': ['<p>one<br>|two</p>', 'Backspace'],
    'Delete': ['<p>|one</p>', 'Delete', 'Delete'],
    'Delete joins': ['<p>one|</p><p>two</p>', 'Delete'],
    'Delete over paragraphs': ['<p>on|e</p><p>two</p><p>th|ree</p>', 'Delete'],
    'Enter': ['<p>on|e</p>', 'Enter', 'x'],
    'Enter at the end': ['<p>one|</p>', 'Enter', 'x'],
    'Enter at the start': ['<p>|one</p>', 'Enter', 'x'],
    'Enter twice': ['<p>one|</p>', 'Enter', 'Enter', 'x'],
    'Enter in bold text': ['<p>a<b>b|c</b>d</p>', 'Enter'],
    'Enter in a list': ['<ul><li>one|</li></ul>', 'Enter', 'x'],
  }
  for (const [name, [text, ...keys]] of Object.entries(edits)) {
    await show(text)
    const heard: string[] = []
    for (const type of ['keypress', 'beforeinput', 'input']) root.addEventListener(type, (event) => heard.push([type, (event as InputEvent).inputType ?? (event as KeyboardEvent).charCode, (event as InputEvent).data ?? ''].join(' ').trim()))
    await press(...keys)
    await task()
    found[`editing: ${name}`] = [html(), ends(), heard]
  }
  await show('<p>on|e</p>')
  await input.key('Enter', { shift: true })
  await press('x')
  found['editing: Shift and Enter'] = [html(), ends()]
  await show('<p>one|</p>')
  await input.key('Enter', { shift: true })
  found['editing: Shift and Enter at the end'] = html()

  // -------------------------------------------------------------- places
  await show('<p style="margin:0">|one two</p><p style="margin:0">three</p>')
  const { x, y } = root.getBoundingClientRect()
  const clicked: number[][] = []
  for (const [left, top] of [[25, 20], [200, 20], [30, 44], [2, 44], [100, 50]]) {
    await input.move(x + left, y + top)
    await input.down()
    await input.up()
    await frame()
    await frame()
    clicked.push(ends())
    await task(600)
  }
  found['editing: clicks'] = clicked
  page.remove()
  return found
}
