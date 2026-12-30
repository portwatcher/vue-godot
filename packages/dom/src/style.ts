import { warn } from './env.js'

/** Properties with an own accessor (`style.marginTop`). Custom properties go through `setProperty`. */
const PROPERTIES = `accent-color align-content align-items align-self all animation animation-delay animation-direction
animation-duration animation-fill-mode animation-iteration-count animation-name animation-play-state
animation-timing-function appearance aspect-ratio backdrop-filter backface-visibility background background-attachment
background-blend-mode background-clip background-color background-image background-origin background-position
background-position-x background-position-y background-repeat background-size block-size border border-block
border-block-color border-block-end border-block-start border-block-style border-block-width border-bottom
border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width
border-collapse border-color border-end-end-radius border-end-start-radius border-image border-inline
border-inline-color border-inline-end border-inline-start border-inline-style border-inline-width border-left
border-left-color border-left-style border-left-width border-radius border-right border-right-color
border-right-style border-right-width border-spacing border-start-end-radius border-start-start-radius border-style
border-top border-top-color border-top-left-radius border-top-right-radius border-top-style border-top-width
border-width bottom box-shadow box-sizing caret-color clear clip clip-path color color-scheme column-count column-gap
column-rule column-width columns contain container container-name container-type content content-visibility
counter-increment counter-reset cursor direction display fill fill-opacity fill-rule filter flex flex-basis
flex-direction flex-flow flex-grow flex-shrink flex-wrap float font font-family font-feature-settings font-kerning
font-size font-stretch font-style font-variant font-variant-numeric font-variation-settings font-weight gap grid
grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end grid-column-start grid-row
grid-row-end grid-row-start grid-template grid-template-areas grid-template-columns grid-template-rows height hyphens
image-rendering inline-size inset inset-block inset-block-end inset-block-start inset-inline inset-inline-end
inset-inline-start isolation justify-content justify-items justify-self left letter-spacing line-break line-clamp
line-height list-style list-style-image list-style-position list-style-type margin margin-block margin-block-end
margin-block-start margin-bottom margin-inline margin-inline-end margin-inline-start margin-left margin-right
margin-top mask mask-image mask-position mask-repeat mask-size max-block-size max-height max-inline-size max-width
min-block-size min-height min-inline-size min-width mix-blend-mode object-fit object-position offset opacity order
orphans outline outline-color outline-offset outline-style outline-width overflow overflow-anchor overflow-wrap
overflow-x overflow-y overscroll-behavior overscroll-behavior-x overscroll-behavior-y padding padding-block
padding-block-end padding-block-start padding-bottom padding-inline padding-inline-end padding-inline-start
padding-left padding-right padding-top perspective perspective-origin place-content place-items place-self
pointer-events position quotes resize right rotate row-gap scale scroll-behavior scroll-margin scroll-margin-top
scroll-padding scroll-snap-align scroll-snap-type scrollbar-color scrollbar-gutter scrollbar-width stroke
stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-opacity stroke-width tab-size table-layout
text-align text-decoration text-decoration-color text-decoration-line text-decoration-style text-indent
text-overflow text-shadow text-transform text-underline-offset text-wrap top touch-action transform
transform-origin transform-style transition transition-behavior transition-delay transition-duration
transition-property transition-timing-function translate unicode-bidi user-select vertical-align
view-transition-name visibility white-space widows width will-change word-break word-spacing writing-mode z-index
zoom`.split(/\s+/)

export abstract class StyleBase {
  abstract getPropertyValue(name: string): string
  abstract setProperty(name: string, value: string | null, priority?: string): void
}

const camelize = (name: string): string => name.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())

for (const name of PROPERTIES) {
  const accessor: PropertyDescriptor & ThisType<StyleBase> = {
    get() {
      return this.getPropertyValue(name)
    },
    set(value: unknown) {
      this.setProperty(name, value === null || value === undefined ? '' : String(value))
    },
    enumerable: true,
    configurable: true,
  }
  const camel = camelize(name)
  Object.defineProperty(StyleBase.prototype, camel, accessor)
  if (camel !== name) Object.defineProperty(StyleBase.prototype, name, { ...accessor, enumerable: false })
  // The engine takes `::-webkit-slider-runnable-track` and the other parts of controls, and scripts ask this name for them.
  if (name === 'appearance') Object.defineProperty(StyleBase.prototype, 'WebkitAppearance', { ...accessor, enumerable: false })
}

export interface StyleOwner {
  /** The text changed: the owner has to write its `style` attribute again. */
  _styleChanged(): void
}

const IMPORTANT = /\s*!\s*important\s*$/i

/** Splits declarations at `;`, but not inside strings, brackets or comments. */
export function parseDeclarations(text: string): [name: string, value: string][] {
  const out: [string, string][] = []
  if (!/["'(/]/.test(text)) {
    for (const part of text.split(';')) push(out, part)
    return out
  }
  let depth = 0
  let quote = ''
  let part = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === '\\') part += text[index++]
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end < 0 ? text.length : end + 1
      continue
    } else if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === ';' && depth <= 0) {
      push(out, part)
      part = ''
      continue
    }
    part += text[index] ?? ''
  }
  push(out, part)
  return out
}

function push(out: [string, string][], part: string): void {
  const colon = part.indexOf(':')
  if (colon < 0) return
  const name = part.slice(0, colon).trim()
  const value = part.slice(colon + 1).trim()
  if (name && value) out.push([name.startsWith('--') ? name : name.toLowerCase(), value])
}

/** `element.style`. Values are not checked: the engine ignores what it cannot read. */
export class CSSStyleDeclaration extends StyleBase {
  private text: string
  private values: Map<string, string> | null = null

  constructor(
    private readonly owner: StyleOwner,
    text: string,
  ) {
    super()
    this.text = text
  }

  private read(): Map<string, string> {
    return (this.values ??= new Map(parseDeclarations(this.text)))
  }

  /** @internal The attribute text. A string that a caller set stays as it is. */
  _write(): string {
    if (this.text === '' && this.values?.size) {
      let text = ''
      for (const [name, value] of this.values) text += `${text ? ' ' : ''}${name}: ${value};`
      this.text = text
    }
    return this.text
  }

  /** @internal The attribute changed from outside. */
  _reset(text: string): void {
    this.text = text
    this.values = null
  }

  private changed(): void {
    this.text = ''
    this.owner._styleChanged()
  }

  get cssText(): string {
    this.read()
    this.text = ''
    return this._write()
  }
  set cssText(text: string) {
    this._reset(String(text ?? ''))
    this.owner._styleChanged()
  }
  get length(): number {
    return this.read().size
  }
  item(index: number): string {
    return [...this.read().keys()][index] ?? ''
  }
  getPropertyValue(name: string): string {
    return this.read().get(name)?.replace(IMPORTANT, '') ?? ''
  }
  getPropertyPriority(name: string): string {
    return IMPORTANT.test(this.read().get(name) ?? '') ? 'important' : ''
  }
  setProperty(name: string, value: string | null, priority = ''): void {
    const text = value === null ? '' : String(value).trim()
    if (!text) {
      this.removeProperty(name)
      return
    }
    // As in a browser: the priority has its own argument.
    if (IMPORTANT.test(text)) return
    const full = priority === 'important' ? `${text} !important` : text
    const values = this.read()
    if (values.get(name) === full) return
    values.set(name, full)
    this.changed()
  }
  removeProperty(name: string): string {
    const old = this.getPropertyValue(name)
    if (this.read().delete(name)) this.changed()
    return old
  }
}

/** `getComputedStyle()`: live and read only. */
export class ComputedStyle extends StyleBase {
  constructor(private readonly resolve: (name: string) => string) {
    super()
  }
  getPropertyValue(name: string): string {
    return this.resolve(name)
  }
  setProperty(): void {
    warn('getComputedStyle() is read only')
  }
}
