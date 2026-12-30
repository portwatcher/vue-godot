// A build tool imports this module, not the app: it needs neither the DOM nor Vue.

interface Block {
  content: string
}
/** The parts of `SFCDescriptor` of `vue/compiler-sfc` that count here. */
export interface VaporDescriptor {
  filename: string
  /** Set by the `vapor` marker in the file. */
  vapor?: boolean
  template: Block | null
  script: Block | null
  scriptSetup: Block | null
}
interface Compiler {
  version: string
  parse(...args: never[]): { descriptor: VaporDescriptor }
}
export interface VaporOptions {
  /** Files that keep the virtual DOM. */
  exclude?: readonly RegExp[]
  /** Hears of each file that keeps the virtual DOM although `exclude` does not name it. */
  onSkip?: (file: string, reason: string) => void
}

const DIRECTIVES = new Set('bind cloak else else-if for html if memo model on once pre show slot text'.split(' '))
/** What Vapor gives to a template. The others are properties of the public instance or of `globalProperties`. */
const GIVEN = new Set(['$attrs', '$emit', '$event', '$props', '$slots', '$style'])

/** Why a component has to keep the virtual DOM, or null. */
export function needsVirtualDom({ filename, script, scriptSetup, template }: VaporDescriptor): string | null {
  if (/[\\/]node_modules[\\/]/.test(filename)) return 'it belongs to a package'
  if (script && !scriptSetup) return 'it has no <script setup>'
  const code = `${script?.content ?? ''}\n${scriptSetup?.content ?? ''}`
  if (/\bgetCurrentInstance\b/.test(code)) return 'getCurrentInstance() is null in Vapor'
  const markup = template?.content ?? ''
  if (/@(?:vue:|vnode)/.test(markup)) return 'Vapor elements have no lifecycle events'
  for (const [, name] of markup.matchAll(/\sv-([a-z][\w-]*)/g)) {
    if (!DIRECTIVES.has(name)) return `v-${name} is a custom directive, and those have another interface in Vapor`
  }
  for (const [name] of markup.matchAll(/(?<![\w$.])\$[a-zA-Z_]\w*/g)) {
    if (!GIVEN.has(name) && !code.includes(name)) return `${name} does not exist in a Vapor template`
  }
  return null
}

/**
 * Compiles a whole app to Vapor components without a change in its files. Takes `vue/compiler-sfc` of Vue 3.6 or
 * later, and returns it for the `compiler` option of the build tool. A component that Vapor cannot run stays as it is.
 * The `vapor` marker in a file always counts.
 */
export function vaporCompiler<T extends Compiler>(compiler: T, { exclude = [], onSkip }: VaporOptions = {}): T {
  const [major, minor] = compiler.version.split('.').map(Number)
  if (major < 3 || (major === 3 && minor < 6)) throw new Error(`Vapor needs Vue 3.6 or later, and this is the compiler of ${compiler.version}`)
  const told = new Set<string>()
  const parse: Compiler['parse'] = (...args) => {
    const result = compiler.parse(...args)
    const { descriptor } = result
    if (descriptor.vapor || exclude.some((pattern) => pattern.test(descriptor.filename))) return result
    const reason = needsVirtualDom(descriptor)
    // A copy: Vue keeps what it parsed, also for another build in this process that wants the virtual DOM.
    if (!reason) return { ...result, descriptor: { ...descriptor, vapor: true } }
    // Build tools parse a file more than once.
    const entry = `${descriptor.filename}: ${reason}`
    if (!told.has(entry)) onSkip?.(descriptor.filename, reason)
    told.add(entry)
    return result
  }
  return { ...compiler, parse }
}
