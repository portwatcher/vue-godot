/** Declarations that answer "no" in `@supports`: Chrome has none of them, but for `auto-phrase`, which needs a word list. */
const UNSUPPORTED = /^\s*(-webkit-hyphens|-webkit-touch-callout|-moz-|-ms-|margin-trim|word-break:\s*auto-phrase)/

/**
 * Evaluates an `@supports` condition at build time. The engine claims every
 * feature unless it is a probe for another browser, so an authored fallback
 * never replaces the modern declaration.
 */
export function evaluateSupports(condition: string): boolean {
  let index = 0
  const skip = () => {
    while (/\s/.test(condition[index] ?? '')) index++
  }
  const word = (text: string) => {
    skip()
    if (condition.slice(index, index + text.length).toLowerCase() !== text) return false
    if (/[\w-]/.test(condition[index + text.length] ?? '')) return false
    index += text.length
    return true
  }
  const group = (): string => {
    const start = ++index
    let depth = 1
    while (index < condition.length && depth > 0) {
      if (condition[index] === '(') depth++
      if (condition[index] === ')') depth--
      index++
    }
    return condition.slice(start, index - 1)
  }
  const unary = (): boolean => {
    if (word('not')) return !unary()
    skip()
    const call = /^[a-z-]+(?=\()/i.exec(condition.slice(index))
    if (call) {
      index += call[0].length
      group()
      return call[0].toLowerCase() === 'selector'
    }
    if (condition[index] !== '(') {
      index = condition.length
      return false
    }
    const inner = group()
    if (/^\s*(\(|not\b)/i.test(inner)) return evaluateSupports(inner)
    return !UNSUPPORTED.test(inner)
  }
  let result = unary()
  for (;;) {
    if (word('and')) result = unary() && result
    else if (word('or')) result = unary() || result
    else return result
  }
}
