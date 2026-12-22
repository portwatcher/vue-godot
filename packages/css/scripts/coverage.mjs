// Counts what a stylesheet uses and says what the engine does with it.
//
//   node scripts/coverage.mjs <final.css> [--rows 200]
//
// "supported": read by the engine. "degraded": read, but simplified (see the note).
// "missing": ignored today. "not needed": has no meaning on a Godot canvas.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import * as csstree from 'css-tree'
import { Features, transform } from 'lightningcss'
import { compileCss } from '../dist/compiler/index.js'
import { packageRoot } from './lib.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { rows: { type: 'string', default: '200' } } })
if (!positionals[0]) throw new Error('Usage: node scripts/coverage.mjs <final.css>')

/** Property names that the native engine reads, taken from its source. */
const engine = fs.readFileSync(path.join(packageRoot, 'native/core/src/style.rs'), 'utf8')
const macro = [...engine.matchAll(/[A-Z]\w+ = ((?:"[a-z-]+"(?: \| )?)+)/g)].flatMap((m) => m[1].match(/[a-z-]+/g))
const read = new Set(macro)

const NOT_NEEDED = new Set([
  'cursor', '-webkit-tap-highlight-color', '-webkit-text-size-adjust', 'text-size-adjust', 'will-change', 'appearance', '-webkit-appearance',
  '-webkit-font-smoothing', '-moz-osx-font-smoothing', 'print-color-adjust', '-webkit-print-color-adjust', 'forced-color-adjust', 'color-scheme',
  'contain', 'content-visibility', 'speak', 'resize', 'touch-callout', '-webkit-touch-callout', 'font-synthesis',
  'text-rendering', 'user-select', '-webkit-user-select', 'scrollbar-width', 'scrollbar-color', 'scrollbar-gutter', 'backface-visibility', '-moz-appearance', 'interpolate-size', 'break-inside', '-webkit-user-drag', 'color-adjust', 'image-rendering',
])
const DEGRADED = {
  background: 'colour and gradients; pictures by address are ignored',
  'background-image': 'gradients only; pictures by address are ignored',
  'box-shadow': 'an inset blur is ignored',
  opacity: 'multiplies into each child, not as a group',
  overflow: 'clips to a rectangle, ignores the radius',
  'overflow-x': 'clips to a rectangle, ignores the radius',
  'overflow-y': 'clips to a rectangle, ignores the radius',
  'border-style': 'every style draws solid',
  'border-color': 'one colour for all four sides',
  'text-overflow': 'cuts without the ellipsis character',
  '-webkit-line-clamp': 'cuts without the ellipsis character',
  'line-clamp': 'cuts without the ellipsis character',
  'text-decoration': 'read, not drawn',
  'text-decoration-line': 'read, not drawn',
  float: 'boxes do not float; it only makes a legend a plain child',
  'z-index': 'sorts inside the parent, not in the stacking context',
  'clip-path': 'polygon() cuts the own background only; other shapes are ignored',
  'text-wrap': 'nowrap only; balance and pretty break like wrap',
  transform: '2D only, origin always at the centre',
  content: 'strings only; no counter() or url()',
  'font-style': 'italic is a slanted cut',
}
const FUNCTIONS = new Set([
  'var', 'calc', 'min', 'max', 'clamp', 'abs', 'sign', 'round', 'mod', 'rem', 'sin', 'cos', 'tan', 'sqrt', 'pow', 'color-mix', 'light-dark',
  'oklch', 'oklab', 'rgb', 'rgba', 'hsl', 'hsla', 'repeat', 'minmax', 'fit-content', 'translate', 'translatex', 'translatey', 'scale', 'scalex',
  'scaley', 'rotate', 'rotatez', 'env', 'attr',
  'cubic-bezier', 'steps', 'linear',
].filter((name) => engineKnows(name)))
const DEGRADED_FUNCTIONS = { env: 'always the fallback value; safe-area insets come from the host later', translate3d: 'z is ignored', scale3d: 'z is ignored' }
const AT_RULES = {
  layer: ['supported', ''], media: ['supported', ''], supports: ['supported', 'evaluated at build time'], property: ['supported', ''],
  container: ['degraded', 'size conditions only'], keyframes: ['supported', ''],
  'font-face': ['missing', 'stored in the table; fonts come from add_font()'], charset: ['not needed', ''],
}

function engineKnows(name) {
  const text = ['value.rs', 'style.rs', 'motion.rs', 'engine.rs', 'table.rs'].map((f) => fs.readFileSync(path.join(packageRoot, 'native/core/src', f), 'utf8')).join('')
  return text.includes(`"${name}"`) || text.includes(`"${name}(`) || text.includes(`b"${name}`)
}

const source = fs.readFileSync(positionals[0], 'utf8')
const flat = new TextDecoder().decode(
  transform({ filename: 'app.css', code: new TextEncoder().encode(source), include: Features.Nesting, errorRecovery: true }).code,
)
const groups = { 'At-rules': new Map(), Selectors: new Map(), Properties: new Map(), 'Media features': new Map(), 'Value functions': new Map() }
const count = (group, name) => groups[group].set(name, (groups[group].get(name) ?? 0) + 1)

const cache = new Map()
const selectorStatus = (sample) => {
  if (!cache.has(sample)) cache.set(sample, compileCss(`${sample}{color:red}`).stats.rules > 0)
  return cache.get(sample) ? ['supported', ''] : ['missing', 'its rule is dropped with a build warning']
}
const samples = new Map()
const selector = (name, sample) => {
  samples.set(name, sample)
  count('Selectors', name)
}
const ast = csstree.parse(flat, { parseCustomProperty: true, onParseError() {} })
csstree.walk(ast, function (node) {
  if (node.type === 'Atrule') count('At-rules', node.name)
  if (this.atrule?.name === 'keyframes' && (node.type === 'Percentage' || node.type === 'TypeSelector')) return
  // Descriptors and `@supports` probes are not properties of an element.
  if (node.type === 'Declaration' && (['property', 'font-face'].includes(this.atrule?.name) || this.atrulePrelude)) return
  switch (node.type) {
    case 'Feature':
      if (this.atrule?.name === 'media') count('Media features', node.name)
      return
    case 'FeatureRange':
      if (this.atrule?.name === 'media') count('Media features', [node.left, node.middle, node.right].find((n) => n?.type === 'Identifier')?.name ?? 'range')
      return
    case 'ClassSelector': return selector('.class', '.a')
    case 'IdSelector': return selector('#id', '#a')
    case 'TypeSelector': return node.name === '*' ? selector('*', '*') : selector('tag', 'a')
    case 'Combinator': return selector(`combinator "${node.name}"`, node.name === ' ' ? 'a b' : `a${node.name}b`)
    case 'AttributeSelector': return selector(`[attr${node.matcher ?? ''}${node.matcher ? '"v"' : ''}${node.flags ? ` ${node.flags}` : ''}]`, csstree.generate(node))
    case 'PseudoClassSelector': return selector(`:${node.name}${node.children ? '()' : ''}`, `a${csstree.generate(node)}`)
    case 'PseudoElementSelector': return selector(`::${node.name}${node.children ? '()' : ''}`, `a${csstree.generate(node)}`)
    case 'Declaration': return count('Properties', node.property.startsWith('--') ? '--* (custom property)' : node.property)
    case 'Function': return count('Value functions', node.name.toLowerCase())
  }
})

const status = {
  'At-rules': (name) => AT_RULES[name] ?? ['missing', ''],
  Selectors: (name) => {
    if (/^::?-(moz|ms)-/.test(name)) return ['not needed', 'for another browser; Chrome drops it too']
    if (/^:(target|visited|autofill|default|fullscreen|user-valid|user-invalid|in-range|out-of-range|defined|host|lang)\b/.test(name)) {
      return ['degraded', 'valid, never matches']
    }
    return selectorStatus(samples.get(name))
  },
  Properties: (name) => {
    if (name.startsWith('--')) return ['supported', '']
    if (DEGRADED[name]) return ['degraded', DEGRADED[name]]
    if (read.has(name)) return ['supported', '']
    if (NOT_NEEDED.has(name) || /^(-moz-|-ms-|webkit-)/.test(name)) return ['not needed', '']
    return ['missing', '']
  },
  'Media features': (name) => (engineKnows(name) ? ['supported', ''] : ['missing', 'never matches']),
  'Value functions': (name) => {
    if (DEGRADED_FUNCTIONS[name]) return ['degraded', DEGRADED_FUNCTIONS[name]]
    return FUNCTIONS.has(name) ? ['supported', ''] : ['missing', '']
  },
}
console.log(`# CSS coverage of ${path.basename(positionals[0])}: ${source.length} bytes`)
for (const [group, counts] of Object.entries(groups)) {
  const rows = [...counts].map(([name, uses]) => [name, uses, ...status[group](name)]).sort((a, b) => b[1] - a[1])
  const total = {}
  for (const [, uses, state] of rows) {
    total[state] ??= [0, 0]
    total[state][0]++
    total[state][1] += uses
  }
  const all = rows.reduce((sum, row) => sum + row[1], 0)
  const summary = Object.entries(total).map(([state, [kinds, uses]]) => `${state} ${kinds} kinds / ${uses} uses (${((100 * uses) / all).toFixed(1)} %)`)
  console.log(`\n## ${group}\n\n${summary.join('; ')}\n\n| ${group} | uses | status | note |\n|---|---|---|---|`)
  for (const [name, uses, state, note] of rows.slice(0, Number(values.rows))) console.log(`| \`${name.replaceAll('|', '\\|')}\` | ${uses} | ${state} | ${note} |`)
}
