import type { CssNode, Selector } from 'css-tree'
import { STATE_BITS } from '../states.js'
import type { TableWriter } from './writer.js'

/** Selector opcodes. Keep in step with `native/core/src/table.rs`. */
export const SEL = {
  universal: 1,
  type: 2,
  id: 3,
  class: 4,
  attribute: 5,
  state: 6,
  is: 7,
  not: 8,
  has: 9,
  nthChild: 10,
  nthLastChild: 11,
  nthOfType: 12,
  nthLastOfType: 13,
  root: 14,
  empty: 15,
  never: 16,
  dir: 17,
  lang: 18,
} as const

/** States that are the absence of another state. */
const NEGATED_STATES: Record<string, keyof typeof STATE_BITS> = {
  enabled: 'disabled',
  valid: 'invalid',
  optional: 'required',
  'read-write': 'read-only',
}

/** Pseudo classes that are valid but can never match in this host. */
const NEVER_PSEUDOS = new Set([
  'target', 'visited', 'autofill', 'default', 'fullscreen',
  'user-valid', 'user-invalid', 'in-range', 'out-of-range', 'defined', 'host',
])

/** The numbers from 5 to 11 are the inner parts of controls. Keep in step with `parts.rs` and `lists.rs` in `native/core/src`. */
export const PSEUDO_ELEMENTS = {
  none: 0,
  before: 1,
  after: 2,
  placeholder: 3,
  '-webkit-input-placeholder': 3,
  backdrop: 4,
  '-webkit-slider-runnable-track': 5,
  '-webkit-slider-thumb': 6,
  '-webkit-progress-bar': 7,
  '-webkit-progress-value': 8,
  '-webkit-color-swatch-wrapper': 9,
  '-webkit-color-swatch': 10,
  'file-selector-button': 11,
  '-webkit-file-upload-button': 11,
  marker: 12,
  /** Only to hide the scroll bars of an element, see `bars.rs`. */
  '-webkit-scrollbar': 13,
} as const
const ATTRIBUTE_OPERATORS = ['', '=', '~=', '|=', '^=', '$=', '*=']
const COMBINATORS: Record<string, number> = { ' ': 1, '>': 2, '+': 3, '~': 4 }

export class UnsupportedSelector extends Error {}

interface Simple {
  op: number
  text?: string
  value?: string
  operator?: number
  ignoreCase?: boolean
  bits?: number
  a?: number
  b?: number
  list?: ComplexSelector[]
}

export interface ComplexSelector {
  /** Compounds from right to left; `combinator` joins to the next one on the left. */
  compounds: { simples: Simple[]; combinator: number }[]
  pseudoElement: number
  specificity: number
}

const pack = (a: number, b: number, c: number) =>
  (Math.min(a, 1023) << 20) | (Math.min(b, 1023) << 10) | Math.min(c, 1023)

const add = (left: number, right: number) =>
  pack(
    (left >>> 20) + (right >>> 20),
    ((left >>> 10) & 1023) + ((right >>> 10) & 1023),
    (left & 1023) + (right & 1023),
  )

const unescapeIdent = (text: string) =>
  text
    .replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_all, hex: string | undefined, char: string) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : char)

function parseNth(node: CssNode | null | undefined): { a: number; b: number } {
  if (node?.type === 'Nth') {
    if (node.selector) throw new UnsupportedSelector(':nth-child(of)')
    return parseNth(node.nth)
  }
  if (node?.type === 'AnPlusB') return { a: Number(node.a ?? 0), b: Number(node.b ?? 0) }
  if (node?.type === 'Identifier') {
    if (node.name === 'odd') return { a: 2, b: 1 }
    if (node.name === 'even') return { a: 2, b: 0 }
  }
  throw new UnsupportedSelector('nth argument')
}

function selectorList(children: Iterable<CssNode>, relative: boolean, forgiving: boolean): ComplexSelector[] {
  const list: ComplexSelector[] = []
  for (const child of children) {
    if (child.type === 'SelectorList') {
      list.push(...selectorList(child.children, relative, forgiving))
    } else if (child.type === 'Selector') {
      try {
        list.push(compileSelector(child, relative))
      } catch (error) {
        if (!forgiving || !(error instanceof UnsupportedSelector)) throw error
      }
    } else {
      throw new UnsupportedSelector(child.type)
    }
  }
  return list
}

const NTH: Record<string, number> = {
  'nth-child': SEL.nthChild,
  'nth-last-child': SEL.nthLastChild,
  'nth-of-type': SEL.nthOfType,
  'nth-last-of-type': SEL.nthLastOfType,
}

function pseudoClass(name: string, children: CssNode[] | null): { simples: Simple[]; specificity: number } {
  const one = (simple: Simple) => ({ simples: [simple], specificity: pack(0, 1, 0) })
  const nth = (op: number, a: number, b: number) => one({ op, a, b })
  if (name in STATE_BITS) return one({ op: SEL.state, bits: STATE_BITS[name as keyof typeof STATE_BITS] })
  if (name in NEGATED_STATES) {
    const inner: ComplexSelector = {
      compounds: [{ simples: [{ op: SEL.state, bits: STATE_BITS[NEGATED_STATES[name]] }], combinator: 0 }],
      pseudoElement: 0,
      specificity: 0,
    }
    return one({ op: SEL.not, list: [inner] })
  }
  switch (name) {
    case 'root': return one({ op: SEL.root })
    case 'empty': return one({ op: SEL.empty })
    case 'first-child': return nth(SEL.nthChild, 0, 1)
    case 'last-child': return nth(SEL.nthLastChild, 0, 1)
    case 'first-of-type': return nth(SEL.nthOfType, 0, 1)
    case 'last-of-type': return nth(SEL.nthLastOfType, 0, 1)
    case 'only-child': return {
      simples: [{ op: SEL.nthChild, a: 0, b: 1 }, { op: SEL.nthLastChild, a: 0, b: 1 }],
      specificity: pack(0, 1, 0),
    }
    case 'is':
    case 'where':
    case 'not':
    case 'has': {
      const list = selectorList(children ?? [], name === 'has', name === 'is' || name === 'where')
      const op = name === 'not' ? SEL.not : name === 'has' ? SEL.has : SEL.is
      const specificity = name === 'where' ? 0 : list.reduce((max, item) => Math.max(max, item.specificity), 0)
      return { simples: [{ op, list }], specificity }
    }
    case 'dir':
    case 'lang': {
      const argument = children?.[0]
      const text = argument && 'name' in argument ? String(argument.name)
        : argument && 'value' in argument ? String(argument.value) : ''
      return one({ op: name === 'dir' ? SEL.dir : SEL.lang, text: text.replace(/["']/g, '').toLowerCase() })
    }
  }
  if (name in NTH) {
    const { a, b } = parseNth(children?.[0])
    return nth(NTH[name], a, b)
  }
  if (NEVER_PSEUDOS.has(name)) return one({ op: SEL.never })
  throw new UnsupportedSelector(`:${name}`)
}

/** Compiles one complex selector, right-most compound first. */
export function compileSelector(selector: Selector, relative = false): ComplexSelector {
  const leftToRight: { simples: Simple[]; joins: number }[] = [{ simples: [], joins: 0 }]
  let specificity = 0
  let pseudoElement: number = PSEUDO_ELEMENTS.none
  for (const node of selector.children) {
    const current = leftToRight[leftToRight.length - 1]
    switch (node.type) {
      case 'Combinator': {
        const combinator = COMBINATORS[node.name]
        if (!combinator) throw new UnsupportedSelector(node.name)
        // `:has(> x)`: the empty compound on the left stands for the scope.
        leftToRight.push({ simples: [], joins: combinator })
        break
      }
      case 'TypeSelector': {
        const name = unescapeIdent(node.name)
        if (name === '*') current.simples.push({ op: SEL.universal })
        else {
          current.simples.push({ op: SEL.type, text: name.toLowerCase() })
          specificity = add(specificity, pack(0, 0, 1))
        }
        break
      }
      case 'IdSelector':
        current.simples.push({ op: SEL.id, text: unescapeIdent(node.name) })
        specificity = add(specificity, pack(1, 0, 0))
        break
      case 'ClassSelector':
        current.simples.push({ op: SEL.class, text: unescapeIdent(node.name) })
        specificity = add(specificity, pack(0, 1, 0))
        break
      case 'AttributeSelector': {
        const operator = ATTRIBUTE_OPERATORS.indexOf(node.matcher ?? '')
        const raw = node.value
        const value = raw === null ? '' : raw.type === 'String' ? raw.value : unescapeIdent(raw.name)
        current.simples.push({
          op: SEL.attribute,
          text: node.name.name.toLowerCase(),
          value,
          operator,
          ignoreCase: node.flags === 'i',
        })
        specificity = add(specificity, pack(0, 1, 0))
        break
      }
      case 'PseudoClassSelector': {
        const name = node.name.toLowerCase()
        if (name === 'before' || name === 'after') {
          pseudoElement = PSEUDO_ELEMENTS[name]
          specificity = add(specificity, pack(0, 0, 1))
          break
        }
        const result = pseudoClass(name, node.children ? [...node.children] : null)
        current.simples.push(...result.simples)
        specificity = add(specificity, result.specificity)
        break
      }
      case 'PseudoElementSelector': {
        const name = node.name.toLowerCase()
        if (!(name in PSEUDO_ELEMENTS)) throw new UnsupportedSelector(`::${name}`)
        pseudoElement = PSEUDO_ELEMENTS[name as keyof typeof PSEUDO_ELEMENTS]
        specificity = add(specificity, pack(0, 0, 1))
        break
      }
      default:
        throw new UnsupportedSelector(node.type)
    }
  }
  if (relative && leftToRight[0].simples.length > 0) {
    // `:has(x)` is `:has(<scope> x)`.
    leftToRight[0].joins = COMBINATORS[' ']
    leftToRight.unshift({ simples: [], joins: 0 })
  }
  const compounds = leftToRight
    .map((compound) => ({ simples: compound.simples, combinator: compound.joins }))
    .reverse()
  return { compounds, pseudoElement, specificity }
}

export function writeSelector(out: TableWriter, selector: ComplexSelector): void {
  out.u8(selector.pseudoElement)
  out.u32(selector.specificity)
  out.u8(selector.compounds.length)
  for (const compound of selector.compounds) {
    out.u8(compound.combinator)
    out.u8(compound.simples.length)
    for (const simple of compound.simples) {
      out.u8(simple.op)
      switch (simple.op) {
        case SEL.type:
        case SEL.id:
        case SEL.class:
        case SEL.dir:
        case SEL.lang:
          out.str(simple.text ?? '')
          break
        case SEL.attribute:
          out.str(simple.text ?? '')
          out.u8(simple.operator ?? 0)
          out.u8(simple.ignoreCase ? 1 : 0)
          out.str(simple.value ?? '')
          break
        case SEL.state:
          out.u32(simple.bits ?? 0)
          break
        case SEL.is:
        case SEL.not:
        case SEL.has:
          out.u16(simple.list?.length ?? 0)
          for (const inner of simple.list ?? []) writeSelector(out, inner)
          break
        case SEL.nthChild:
        case SEL.nthLastChild:
        case SEL.nthOfType:
        case SEL.nthLastOfType:
          out.i32(simple.a ?? 0)
          out.i32(simple.b ?? 0)
          break
      }
    }
  }
}
