import type { Document } from './document.js'
import { Comment, DocumentFragment, Element, HTML_NS, type Node, type ParentNode, SVG_NS, Text } from './tree.js'

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
/** Their content is text; true where entities count in it. */
const RAW_TEXT = new Map([['script', false], ['style', false], ['iframe', false], ['textarea', true], ['title', true]])
/** Drop one line break right after the tag. */
const FIRST_BREAK = new Set(['pre', 'textarea', 'listing'])
/** Never created from HTML text, except in a `<template>`: they would load or run something. */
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

const COMMENT = /<!--(?:-?>|([^]*?)(?:--!?>|$))/y
/** `<!>`, `<!doctype html>`, `<?xml …>` and `</>`: a comment, or nothing. */
const BOGUS = /<([!?]|\/(?![a-zA-Z]))([^>]*)>?/y
const TAG = /<(\/?)([a-zA-Z][^\s/>]*)/y
/** One attribute, or the end of the tag. */
const ATTRIBUTE = /([\s/]*)(?:(>)|([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?)/y

function match(pattern: RegExp, html: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(html)
}

/**
 * Reads HTML that a compiler or a serializer wrote. It does not repair broken
 * markup as a browser does: no implied `<tbody>`, no auto-closed `<p>`.
 *
 * Text for a `<template>` comes from a compiler: Vue finds the nodes of it by
 * their position, so every one is kept. Nothing in it can load or run here.
 */
export function parseHtml(document: Document, source: string, context: Element): DocumentFragment {
  const html = source.includes('\r') ? source.replace(/\r\n?/g, '\n') : source
  const root = new DocumentFragment(document)
  const keepsAll = context.localName === 'template'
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
  const comment = (data: string): void => {
    parent.insertBefore(new Comment(document, data), null)
  }
  while (at < html.length) {
    const open = html.indexOf('<', at)
    if (open < 0) {
      text(html.slice(at))
      break
    }
    if (open > at) text(html.slice(at, open))
    let found = match(COMMENT, html, open)
    if (found) {
      comment(found[1] ?? '')
      at = COMMENT.lastIndex
      continue
    }
    found = match(BOGUS, html, open)
    if (found) {
      const [, kind, data] = found
      if (kind === '?') comment(`?${data}`)
      else if (kind === '!' ? !/^doctype/i.test(data) : data) comment(data)
      at = BOGUS.lastIndex
      continue
    }
    found = match(TAG, html, open)
    if (!found) {
      text('<')
      at = open + 1
      continue
    }
    at = TAG.lastIndex
    const [, closing, name] = found
    const lower = name.toLowerCase()
    const space = lower === 'svg' ? SVG_NS : namespace()
    const element = closing ? null : document.createElementNS(space, space === HTML_NS ? lower : name)
    let selfClosing = false
    for (;;) {
      const part = match(ATTRIBUTE, html, at)
      // A tag without an end is no tag.
      if (!part) return root
      at = ATTRIBUTE.lastIndex
      const [, gap, end, key, double, single, bare] = part
      if (end) {
        selfClosing = gap.endsWith('/')
        break
      }
      if (!element || element.hasAttribute(key) || (!keepsAll && /^on/i.test(key))) continue
      element.setAttribute(key, decodeEntities(double ?? single ?? bare ?? ''))
    }
    if (!element) {
      const level = stack.findLastIndex((entry) => entry.name === lower)
      if (level >= 0) {
        parent = stack[level].parent
        stack.length = level
      }
      continue
    }
    const dropped = !keepsAll && DROPPED.has(lower)
    if (!dropped) parent.insertBefore(element, null)
    if (VOID.has(lower) || (space !== HTML_NS && selfClosing)) continue
    if (space === HTML_NS && FIRST_BREAK.has(lower)) at += html[at] === '\n' ? 1 : 0
    const entities = RAW_TEXT.get(lower)
    if (!dropped && entities === undefined) {
      stack.push({ name: lower, parent })
      parent = element._contentRoot()
      continue
    }
    const end = html.toLowerCase().indexOf(`</${lower}`, at)
    const content = html.slice(at, end < 0 ? undefined : end)
    if (!dropped) element.textContent = entities ? decodeEntities(content) : content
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
  const raw = node instanceof Element && node.namespaceURI === HTML_NS && RAW_TEXT.get(node.localName) === false
  for (let child = root.firstChild; child; child = child.nextSibling) out += raw && child instanceof Text ? child.data : serializeNode(child)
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
