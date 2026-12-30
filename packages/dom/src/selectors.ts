import { words } from './lists.js'
import type { Element } from './tree.js'

type Test = (element: Element, scope: Element | null) => boolean
interface Compound {
  tests: Test[]
  /** Relation to the compound on the left. */
  combinator: '' | ' ' | '>' | '+' | '~'
}
/** Compounds from right to left. */
type Selector = Compound[]

const cache = new Map<string, Selector[]>()

export function parseSelectors(source: string): Selector[] {
  let list = cache.get(source)
  if (!list) {
    list = new Parser(source).list(true)
    cache.set(source, list)
  }
  return list
}

export function matchesAny(list: Selector[], element: Element, scope: Element | null): boolean {
  return list.some((selector) => matchFrom(selector, 0, element, scope))
}

function matchFrom(selector: Selector, at: number, element: Element, scope: Element | null): boolean {
  const { tests, combinator } = selector[at]
  for (const test of tests) if (!test(element, scope)) return false
  const next = at + 1
  switch (combinator) {
    case '':
      return true
    case '>': {
      const up = element.parentElement
      return up !== null && matchFrom(selector, next, up, scope)
    }
    case ' ':
      for (let up = element.parentElement; up; up = up.parentElement) if (matchFrom(selector, next, up, scope)) return true
      return false
    case '+': {
      const before = element.previousElementSibling
      return before !== null && matchFrom(selector, next, before, scope)
    }
    case '~':
      for (let before = element.previousElementSibling; before; before = before.previousElementSibling) {
        if (matchFrom(selector, next, before, scope)) return true
      }
      return false
  }
}

const NAME = /(?:[-\w\u0080-\uffff]|\\[0-9a-fA-F]{1,6}\s?|\\[^\n])+/y
const ATTRIBUTE = /\[\s*((?:[-\w:\u0080-\uffff]|\\.)+)\s*(?:([~|^$*]?=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\]]+))\s*([iIsS])?\s*)?\]/y

function unescapeCss(text: string): string {
  if (!text.includes('\\')) return text
  return text.replace(/\\(?:([0-9a-fA-F]{1,6})\s?|(.))/g, (_, hex: string | undefined, char: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : char,
  )
}

/** `CSS.escape()` */
export function escapeCss(value: string): string {
  return String(value).replace(/^-?\d|^-$|[^-\w\u0080-\uffff]/g, (match) => {
    const digit = match[match.length - 1]
    if (/\d/.test(digit)) return `${match.slice(0, -1)}\\${digit.charCodeAt(0).toString(16)} `
    return `\\${match}`
  })
}

class Parser {
  private at = 0
  constructor(private readonly source: string) {}

  private fail(): never {
    const error = new SyntaxError(`'${this.source}' is not a valid selector`)
    error.name = 'SyntaxError'
    throw error
  }
  private space(): boolean {
    const start = this.at
    while (/\s/.test(this.source[this.at] ?? '')) this.at++
    return this.at > start
  }
  private take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at
    const match = pattern.exec(this.source)
    if (match) this.at += match[0].length
    return match
  }
  private name(): string {
    return unescapeCss((this.take(NAME) ?? this.fail())[0])
  }

  list(whole: boolean): Selector[] {
    const out: Selector[] = []
    do {
      this.space()
      out.push(this.selector())
      this.space()
    } while (this.source[this.at] === ',' && ++this.at)
    if (whole ? this.at < this.source.length : this.source[this.at++] !== ')') this.fail()
    return out
  }

  private selector(): Selector {
    const out: Selector = []
    let combinator: Compound['combinator'] = ''
    for (;;) {
      out.unshift({ tests: this.compound(), combinator })
      const spaced = this.space()
      const char = this.source[this.at]
      if (char === '>' || char === '+' || char === '~') {
        combinator = char
        this.at++
        this.space()
      } else if (spaced && char !== undefined && char !== ',' && char !== ')') {
        combinator = ' '
      } else {
        return out
      }
    }
  }

  private compound(): Test[] {
    const tests: Test[] = []
    for (;;) {
      const start = this.at
      const char = this.source[start]
      if (char === '*') {
        this.at++
        tests.push(() => true)
      } else if (char === '.') {
        this.at++
        const name = this.name()
        tests.push((element) => element.classList.contains(name))
      } else if (char === '#') {
        this.at++
        const id = this.name()
        tests.push((element) => element.getAttribute('id') === id)
      } else if (char === '[') {
        tests.push(this.attribute())
      } else if (char === ':') {
        this.at++
        tests.push(this.pseudo())
      } else if (start < this.source.length && !/[\s>+~,)]/.test(char)) {
        if (tests.length) this.fail()
        const tag = this.name()
        const lower = tag.toLowerCase()
        tests.push((element) => element.localName === tag || element.localName === lower)
      } else {
        if (!tests.length) this.fail()
        return tests
      }
    }
  }

  private attribute(): Test {
    const match = this.take(ATTRIBUTE) ?? this.fail()
    const name = unescapeCss(match[1])
    const operator = match[2]
    if (!operator) return (element) => element.hasAttribute(name)
    const ignoreCase = match[6]?.toLowerCase() === 'i'
    const fold = (text: string): string => (ignoreCase ? text.toLowerCase() : text)
    const wanted = fold(unescapeCss(match[3] ?? match[4] ?? match[5] ?? ''))
    return (element) => {
      const raw = element.getAttribute(name)
      if (raw === null) return false
      const value = fold(raw)
      switch (operator) {
        case '=':
          return value === wanted
        case '~=':
          return wanted !== '' && words(value).includes(wanted)
        case '|=':
          return value === wanted || value.startsWith(`${wanted}-`)
        case '^=':
          return wanted !== '' && value.startsWith(wanted)
        case '$=':
          return wanted !== '' && value.endsWith(wanted)
        default:
          return wanted !== '' && value.includes(wanted)
      }
    }
  }

  private pseudo(): Test {
    const name = this.name().toLowerCase()
    if (this.source[this.at] === '(') {
      this.at++
      switch (name) {
        case 'not': {
          const list = this.list(false)
          return (element, scope) => !matchesAny(list, element, scope)
        }
        case 'is':
        case 'where': {
          const list = this.list(false)
          return (element, scope) => matchesAny(list, element, scope)
        }
        case 'has': {
          const list = this.list(false)
          return (element, scope) => descendants(element).some((below) => matchesAny(list, below, scope))
        }
        case 'nth-child':
        case 'nth-last-child': {
          const end = this.source.indexOf(')', this.at)
          if (end < 0) this.fail()
          const [a, b] = parseNth(this.source.slice(this.at, end)) ?? this.fail()
          this.at = end + 1
          return (element) => {
            let position = 1
            const last = name === 'nth-last-child'
            for (let next = step(element, last); next; next = step(next, last)) position++
            return a === 0 ? position === b : (position - b) % a === 0 && (position - b) / a >= 0
          }
        }
        default:
          return this.fail()
      }
    }
    switch (name) {
      case 'root':
        return (element) => element.parentNode === element.ownerDocument
      case 'scope':
        return (element, scope) => (scope ? element === scope : element.parentNode === element.ownerDocument)
      case 'first-child':
        return (element) => element.previousElementSibling === null
      case 'last-child':
        return (element) => element.nextElementSibling === null
      case 'only-child':
        return (element) => element.previousElementSibling === null && element.nextElementSibling === null
      case 'empty':
        return (element) => !element.childNodes.some((node) => node.nodeType === 1 || (node.nodeType === 3 && node.nodeValue !== ''))
      case 'checked':
      case 'disabled':
      case 'enabled':
      case 'required':
      case 'optional':
      case 'open':
      case 'modal':
      case 'invalid':
      case 'valid':
      case 'focus':
      case 'focus-within':
      case 'hover':
      case 'active':
        return (element) => element._matchesState(name)
      default:
        return this.fail()
    }
  }
}

function step(element: Element, forward: boolean): Element | null {
  return forward ? element.nextElementSibling : element.previousElementSibling
}

function descendants(element: Element): Element[] {
  return element.children.flatMap((child) => [child, ...descendants(child)])
}

function parseNth(source: string): [number, number] | null {
  const text = source.replace(/\s+/g, '').toLowerCase()
  if (text === 'odd') return [2, 1]
  if (text === 'even') return [2, 0]
  const match = /^(?:([+-]?\d*)n)?([+-]?\d+)?$/.exec(text)
  if (!match || !text) return null
  const a = match[1] === undefined ? 0 : /\d/.test(match[1]) ? Number(match[1]) : match[1] === '-' ? -1 : 1
  return [a, Number(match[2] ?? 0)]
}
