// The alternative to `@vue/runtime-dom` that the benchmark compares: a renderer
// that knows the DOM classes and leaves out every step that a browser needs.
import { createRenderer, type RendererOptions } from '@vue/runtime-core'
import { normalizeClass, normalizeStyle, stringifyStyle } from '@vue/shared'
import { Comment, type Document, type Element, type Event, type Node, type ParentNode, Text } from '../src/index'

interface Invoker {
  (event: Event): void
  value: (event: Event) => void
}
const invokers = new WeakMap<Element, Record<string, Invoker>>()

export function createDirectRenderer(document: Document) {
  const options: RendererOptions<Node, ParentNode> = {
    createElement: (tag, namespace) => (namespace === 'svg' ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)),
    createText: (text) => new Text(document, text),
    createComment: (text) => new Comment(document, text),
    setText: (node, text) => {
      ;(node as Text).data = text
    },
    setElementText: (element, text) => {
      element.textContent = text
    },
    insert: (child, parent, anchor) => {
      parent.insertBefore(child, anchor ?? null)
    },
    remove: (child) => child.parentNode?.removeChild(child),
    parentNode: (node) => node.parentNode,
    nextSibling: (node) => node.nextSibling,
    patchProp(target, key, _old, value) {
      const element = target as Element
      if (key === 'class') {
        element._setAttribute('class', normalizeClass(value))
      } else if (key === 'style') {
        element.setAttribute('style', typeof value === 'string' ? value : stringifyStyle(normalizeStyle(value)))
      } else if (key[0] === 'o' && key[1] === 'n') {
        const type = key.slice(2).toLowerCase()
        const own = invokers.get(element) ?? {}
        invokers.set(element, own)
        if (own[type]) own[type].value = value
        else {
          const invoker = ((event: Event) => invoker.value(event)) as Invoker
          invoker.value = value
          own[type] = invoker
          element.addEventListener(type, invoker)
        }
      } else if (value === null || value === undefined || value === false) element.removeAttribute(key)
      else element.setAttribute(key, value === true ? '' : value)
    },
  }
  return createRenderer(options)
}

interface Bare {
  parent: Bare | null
}
/** The floor: what Vue itself costs when the host does nothing. */
export function createNullRenderer() {
  const make = (): Bare => ({ parent: null })
  return createRenderer<Bare, Bare>({
    createElement: make,
    createText: make,
    createComment: make,
    setText() {},
    setElementText() {},
    insert(child, parent) {
      child.parent = parent
    },
    remove(child) {
      child.parent = null
    },
    parentNode: (node) => node.parent,
    nextSibling: () => null,
    patchProp() {},
  })
}
