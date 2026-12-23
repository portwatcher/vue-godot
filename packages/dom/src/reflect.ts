import type { Element } from './tree.js'

export type Prototype = { prototype: Element }

/** Properties that mirror an attribute. Vue asks `key in element` and `typeof element[key]`. */
export function reflect(kind: 'string' | 'boolean' | 'number', targets: Prototype[], names: string): void {
  for (const entry of names.split(' ')) {
    const [property, attribute = property.toLowerCase()] = entry.split(':')
    const accessor: PropertyDescriptor & ThisType<Element> = {
      configurable: true,
      enumerable: true,
      get() {
        const value = this.getAttribute(attribute)
        if (kind === 'boolean') return value !== null
        if (kind === 'string') return value ?? ''
        return value === null || Number.isNaN(Number(value)) ? 0 : Number(value)
      },
      set(value: unknown) {
        if (kind !== 'boolean') this.setAttribute(attribute, value)
        else if (value) this.setAttribute(attribute, '')
        else this.removeAttribute(attribute)
      },
    }
    for (const target of targets) Object.defineProperty(target.prototype, property, accessor)
  }
}
