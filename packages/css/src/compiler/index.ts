import * as csstree from 'css-tree'
import type { Atrule, Block, CssNode, Rule, StyleSheet } from 'css-tree'
import { Features, transform } from 'lightningcss'
import { compileSelector, UnsupportedSelector, writeSelector } from './selectors.js'
import type { ComplexSelector } from './selectors.js'
import { evaluateSupports } from './supports.js'
import { TableWriter } from './writer.js'

export { evaluateSupports } from './supports.js'
export { PSEUDO_ELEMENTS, SEL, STATE_BITS } from './selectors.js'

export const TABLE_MAGIC = 'VGCS'
export const TABLE_VERSION = 1
/** Layer order of rules outside every `@layer`: after all named layers. */
export const UNLAYERED = 0xffff

export interface CompileWarning {
  kind: 'selector' | 'at-rule' | 'syntax'
  message: string
  count: number
}

export interface CompileResult {
  table: Uint8Array
  stats: { rules: number; selectors: number; declarations: number; bytes: number }
  warnings: CompileWarning[]
}

interface CompiledRule {
  media: string
  container: string
  layer: string | null
  selectors: ComplexSelector[]
  declarations: Declaration[]
}

interface Declaration {
  property: string
  value: string
  important: boolean
}

interface Scope {
  media: string[]
  container: string[]
  layer: string | null
}

const compact = (text: string) => text.replace(/\s+/g, ' ').trim()

function declarationsOf(block: Block): Declaration[] {
  const list: Declaration[] = []
  for (const node of block.children) {
    if (node.type !== 'Declaration') continue
    const custom = node.property.startsWith('--')
    list.push({
      property: custom ? node.property : node.property.toLowerCase(),
      value: compact(csstree.generate(node.value)),
      important: Boolean(node.important),
    })
  }
  return list
}

/** Layer names in declaration order. A nested layer sorts before its parent's own rules. */
class LayerOrder {
  private readonly children = new Map<string, string[]>([['', []]])
  private anonymous = 0

  declare(parent: string | null, name: string | null): string {
    let path = parent ?? ''
    for (const part of (name ?? `<anonymous ${this.anonymous++}>`).split('.')) {
      const siblings = this.children.get(path) ?? []
      this.children.set(path, siblings)
      const next = path ? `${path}.${part}` : part
      if (!siblings.includes(next)) siblings.push(next)
      if (!this.children.has(next)) this.children.set(next, [])
      path = next
    }
    return path
  }

  resolve(): Map<string, number> {
    const order = new Map<string, number>()
    const visit = (path: string) => {
      for (const child of this.children.get(path) ?? []) visit(child)
      if (path) order.set(path, order.size)
    }
    visit('')
    return order
  }
}

/**
 * Compiles final CSS (after Tailwind, PostCSS and `<style scoped>` handling)
 * to the binary rule table that the native engine loads.
 */
export function compileCss(source: string, options: { filename?: string } = {}): CompileResult {
  const warnings = new Map<string, CompileWarning>()
  const warn = (kind: CompileWarning['kind'], message: string) => {
    const key = `${kind}\0${message}`
    const known = warnings.get(key)
    if (known) known.count++
    else warnings.set(key, { kind, message, count: 1 })
  }

  const flat = transform({
    filename: options.filename ?? 'app.css',
    code: new TextEncoder().encode(source),
    include: Features.Nesting,
    errorRecovery: true,
    minify: false,
  })
  for (const warning of flat.warnings) warn('syntax', warning.message)
  const ast = csstree.parse(new TextDecoder().decode(flat.code), {
    parseValue: false,
    parseCustomProperty: false,
  }) as StyleSheet

  const layers = new LayerOrder()
  const rules: CompiledRule[] = []
  const properties = new Map<string, { inherits: boolean; initial: string | null }>()
  const keyframes = new Map<string, { offsets: number[]; declarations: Declaration[] }[]>()
  const fontFaces: Declaration[][] = []

  const visitRule = (rule: Rule, scope: Scope) => {
    if (rule.prelude.type !== 'SelectorList') return
    const selectors: ComplexSelector[] = []
    for (const selector of rule.prelude.children) {
      if (selector.type !== 'Selector') continue
      try {
        selectors.push(compileSelector(selector))
      } catch (error) {
        if (!(error instanceof UnsupportedSelector)) throw error
        warn('selector', error.message)
      }
    }
    const declarations = declarationsOf(rule.block)
    if (selectors.length === 0 || declarations.length === 0) return
    rules.push({
      media: scope.media.join('&&'),
      container: scope.container.join(' and '),
      layer: scope.layer,
      selectors,
      declarations,
    })
  }

  const visitAtrule = (rule: Atrule, scope: Scope) => {
    const prelude = rule.prelude ? compact(csstree.generate(rule.prelude)) : ''
    const children = rule.block?.children
    switch (rule.name.toLowerCase()) {
      case 'media':
        if (children) visit(children, { ...scope, media: [...scope.media, prelude] })
        return
      case 'container':
        if (children) visit(children, { ...scope, container: [...scope.container, prelude] })
        return
      case 'supports':
        if (children && evaluateSupports(prelude)) visit(children, scope)
        return
      case 'layer': {
        if (!children) {
          for (const name of prelude.split(',')) layers.declare(scope.layer, name.trim())
          return
        }
        visit(children, { ...scope, layer: layers.declare(scope.layer, prelude || null) })
        return
      }
      case 'property': {
        const values = new Map(rule.block ? declarationsOf(rule.block).map((d) => [d.property, d.value]) : [])
        properties.set(prelude, {
          inherits: values.get('inherits') !== 'false',
          initial: values.get('initial-value') ?? null,
        })
        return
      }
      case 'keyframes': {
        const frames: { offsets: number[]; declarations: Declaration[] }[] = []
        for (const child of children ?? []) {
          if (child.type !== 'Rule') continue
          const offsets = csstree.generate(child.prelude).split(',').map((part) => {
            const text = part.trim()
            return text === 'from' ? 0 : text === 'to' ? 1 : parseFloat(text) / 100
          })
          frames.push({ offsets, declarations: declarationsOf(child.block) })
        }
        keyframes.set(prelude, frames)
        return
      }
      case 'font-face':
        if (rule.block) fontFaces.push(declarationsOf(rule.block))
        return
      case 'charset':
        return
      default:
        warn('at-rule', `@${rule.name}`)
    }
  }

  const visit = (nodes: Iterable<CssNode>, scope: Scope) => {
    for (const node of nodes) {
      if (node.type === 'Rule') visitRule(node, scope)
      else if (node.type === 'Atrule') visitAtrule(node, scope)
    }
  }
  visit(ast.children, { media: [], container: [], layer: null })

  const order = layers.resolve()
  const out = new TableWriter()
  const writeDeclarations = (declarations: Declaration[]) => {
    out.u16(declarations.length)
    for (const { property, value, important } of declarations) {
      out.str(property)
      out.str(value)
      out.u8(important ? 1 : 0)
    }
  }
  out.u32(properties.size)
  for (const [name, { inherits, initial }] of properties) {
    out.str(name)
    out.u8(inherits ? 1 : 0)
    out.u8(initial === null ? 0 : 1)
    out.str(initial ?? '')
  }
  out.u32(keyframes.size)
  for (const [name, frames] of keyframes) {
    out.str(name)
    out.u16(frames.reduce((sum, frame) => sum + frame.offsets.length, 0))
    for (const frame of frames) {
      for (const offset of frame.offsets) {
        out.f32(offset)
        writeDeclarations(frame.declarations)
      }
    }
  }
  out.u32(fontFaces.length)
  for (const face of fontFaces) writeDeclarations(face)
  out.u32(rules.length)
  let selectorCount = 0
  let declarationCount = 0
  for (const rule of rules) {
    out.u16(rule.layer === null ? UNLAYERED : (order.get(rule.layer) ?? UNLAYERED))
    out.str(rule.media)
    out.str(rule.container)
    out.u16(rule.selectors.length)
    for (const selector of rule.selectors) writeSelector(out, selector)
    writeDeclarations(rule.declarations)
    selectorCount += rule.selectors.length
    declarationCount += rule.declarations.length
  }
  const table = out.finish(TABLE_MAGIC, TABLE_VERSION)
  return {
    table,
    stats: {
      rules: rules.length,
      selectors: selectorCount,
      declarations: declarationCount,
      bytes: table.length,
    },
    warnings: [...warnings.values()],
  }
}
