import type { Element } from './tree.js'

/** Splits at the white space of HTML. A non-breaking space is a part of the name. */
export const words = (text: string | null): string[] => (text ? text.split(/[\t\n\f\r ]+/).filter(Boolean) : [])

/** `classList` */
export class DOMTokenList {
  constructor(private readonly element: Element) {}

  private read(): string[] {
    return [...new Set(words(this.element.getAttribute('class')))]
  }
  private write(tokens: string[]): void {
    this.element.setAttribute('class', tokens.join(' '))
  }
  get length(): number {
    return this.read().length
  }
  get value(): string {
    return this.element.getAttribute('class') ?? ''
  }
  set value(text: string) {
    this.element.setAttribute('class', text)
  }
  item(index: number): string | null {
    return this.read()[index] ?? null
  }
  contains(token: string): boolean {
    const text = this.element.getAttribute('class')
    return text !== null && text.includes(token) && words(text).includes(token)
  }
  add(...tokens: string[]): void {
    const now = this.read()
    const added = tokens.filter((token) => !now.includes(token))
    if (added.length) this.write([...now, ...added])
  }
  remove(...tokens: string[]): void {
    const now = this.read()
    const left = now.filter((token) => !tokens.includes(token))
    if (left.length !== now.length) this.write(left)
  }
  toggle(token: string, force?: boolean): boolean {
    const wanted = force ?? !this.contains(token)
    if (wanted) this.add(token)
    else this.remove(token)
    return wanted
  }
  replace(from: string, to: string): boolean {
    const now = this.read()
    if (!now.includes(from)) return false
    this.write([...new Set(now.map((token) => (token === from ? to : token)))])
    return true
  }
  forEach(callback: (token: string, index: number) => void): void {
    this.read().forEach(callback)
  }
  [Symbol.iterator](): IterableIterator<string> {
    return this.read()[Symbol.iterator]()
  }
  toString(): string {
    return this.value
  }
}

const dataName = (key: string): string => `data-${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`

/** `dataset` */
export function createDataset(element: Element): Record<string, string | undefined> {
  return new Proxy<Record<string, string | undefined>>(
    {},
    {
      get: (_, key) => (typeof key === 'string' ? (element.getAttribute(dataName(key)) ?? undefined) : undefined),
      set(_, key, value) {
        if (typeof key === 'string') element.setAttribute(dataName(key), String(value))
        return true
      },
      deleteProperty(_, key) {
        if (typeof key === 'string') element.removeAttribute(dataName(key))
        return true
      },
      has: (_, key) => typeof key === 'string' && element.hasAttribute(dataName(key)),
      ownKeys: () =>
        element
          .getAttributeNames()
          .filter((name) => name.startsWith('data-'))
          .map((name) => name.slice(5).replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())),
      getOwnPropertyDescriptor: (_, key) =>
        typeof key === 'string' && element.hasAttribute(dataName(key))
          ? { configurable: true, enumerable: true, writable: true, value: element.getAttribute(dataName(key)) ?? '' }
          : undefined,
    },
  )
}

/** The answer of `querySelectorAll` and `childNodes`: an array with `item()`, not a live list. */
export class NodeList<T> extends Array<T> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array
  }
  item(index: number): T | null {
    return this[index] ?? null
  }
}
