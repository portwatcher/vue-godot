import type { Document } from './document.js'
import { Comment, DocumentFragment, Element, HTML_NS, type Node, type ParentNode, SVG_NS, Text } from './tree.js'

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title'])
/** Never created from HTML text: they would load or run something. */
const DROPPED = new Set(['script', 'iframe', 'object', 'embed', 'base', 'link', 'meta', 'style'])
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  times: '×',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
}

export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? whole
    const code = parseInt(hex ?? decimal ?? '', hex ? 16 : 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd'
  })
}

const TAG = /<(\/?)([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/y
const ATTRIBUTE = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

/**
 * Reads HTML that a compiler or a serializer wrote. It does not repair broken
 * markup as a browser does: no implied `<tbody>`, no auto-closed `<p>`.
 */
export function parseHtml(document: Document, html: string, context: Element): DocumentFragment {
  const root = new DocumentFragment(document)
  let parent: ParentNode = root
  const stack: { name: string; parent: ParentNode }[] = []
  let at = 0
  const namespace = (): string => {
    const element = parent instanceof Element ? parent : context
    return element.localName === 'foreignObject' ? HTML_NS : element.namespaceURI
  }
  const text = (data: string): void => {
    if (data) parent.insertBefore(new Text(document, decodeEntities(data)), null)
  }
  while (at < html.length) {
    const open = html.indexOf('<', at)
    if (open < 0) {
      text(html.slice(at))
      break
    }
    if (open > at) text(html.slice(at, open))
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4)
      parent.insertBefore(new Comment(document, html.slice(open + 4, end < 0 ? undefined : end)), null)
      at = end < 0 ? html.length : end + 3
      continue
    }
    TAG.lastIndex = open
    const match = TAG.exec(html)
    if (!match) {
      text('<')
      at = open + 1
      continue
    }
    at = TAG.lastIndex
    const [, closing, name, rest] = match
    const lower = name.toLowerCase()
    if (closing) {
      const level = stack.findLastIndex((entry) => entry.name === lower)
      if (level >= 0) {
        parent = stack[level].parent
        stack.length = level
      }
      continue
    }
    const space = lower === 'svg' ? SVG_NS : namespace()
    const element = document.createElementNS(space, space === HTML_NS ? lower : name)
    for (const [, key, double, single, bare] of rest.matchAll(ATTRIBUTE)) {
      if (/^on/i.test(key)) continue
      element.setAttribute(key, decodeEntities(double ?? single ?? bare ?? ''))
    }
    if (!DROPPED.has(lower)) parent.insertBefore(element, null)
    if (VOID.has(lower) || (space !== HTML_NS && /\/\s*$/.test(rest))) continue
    if (!DROPPED.has(lower) && !RAW_TEXT.has(lower)) {
      stack.push({ name: lower, parent })
      parent = element._contentRoot()
      continue
    }
    const end = html.toLowerCase().indexOf(`</${lower}`, at)
    if (!DROPPED.has(lower)) element.textContent = decodeEntities(html.slice(at, end < 0 ? undefined : end))
    at = end < 0 ? html.length : html.indexOf('>', end) + 1 || html.length
  }
  return root
}

const escapeText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/\u00a0/g, '&nbsp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Chrome 138 and later also escape `<` and `>` in an attribute. */
const escapeAttribute = (text: string): string => escapeText(text).replace(/"/g, '&quot;')

export function serializeChildren(node: Node): string {
  let out = ''
  const root = node instanceof Element ? node._contentRoot() : node
  for (let child = root.firstChild; child; child = child.nextSibling) out += serializeNode(child)
  return out
}

export function serializeNode(node: Node): string {
  if (node instanceof Text) return escapeText(node.data)
  if (node instanceof Comment) return `<!--${node.data}-->`
  if (!(node instanceof Element)) return serializeChildren(node)
  let out = `<${node.localName}`
  for (const { name, value } of node.attributes) out += ` ${name}="${escapeAttribute(value)}"`
  out += '>'
  if (node.namespaceURI === HTML_NS && VOID.has(node.localName)) return out
  return `${out}${serializeChildren(node)}</${node.localName}>`
}
