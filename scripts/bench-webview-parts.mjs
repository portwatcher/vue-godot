// What the CSS engine does inside the layout and inside the call with the changes, from a file of /usr/bin/sample.
// The counts of `bench-webview.mjs` say how much these two cost, this says what it is spent on.
import fs from 'node:fs'

/** A sample belongs to the nearest function above it that is named here. Pseudo elements keep the styles below them. */
const PARTS = [
  ['removal', ['::drop_box', 'Engine::release']],
  ['styles of pseudo elements', ['restyle_pseudos']],
  ['styles', ['Engine::restyle', 'Engine::compute']],
  ['shaping text', ['Host$GT$::shape']],
  ['breaking lines', ['Host$GT$::wrap']],
  ['boxes', ['build_boxes', 'Engine$GT$::update::']],
  ['paint', ['::paint::', 'Engine$GT$::paint']],
  ['reading the changes', ['ffi::apply']],
]
const LAYOUT = [
  'styles',
  'styles of pseudo elements',
  'shaping text',
  'breaking lines',
  'boxes',
]
const CALL = ['reading the changes', 'removal']

/** Samples of the main thread by part. */
export function countParts(text) {
  const counts = {}
  const add = (part, count) => (counts[part] = (counts[part] ?? 0) + count)
  let stack = []
  let main = false
  for (const line of text.split('\n')) {
    if (line.startsWith('Total number in stack')) break
    const thread = /^ {4}\d+ (Thread_.*)$/.exec(line)
    if (thread) {
      main = /main-thread|Main Thread/.test(thread[1])
      stack = []
      continue
    }
    const node = main && /^ {4}([ +!:|]*)(\d+) (.*)$/.exec(line)
    if (!node) continue
    const [depth, count] = [node[1].length, Number(node[2])]
    while (stack.length && stack.at(-1).depth >= depth) stack.pop()
    const above = stack.at(-1)?.part ?? 'other'
    const part =
      above === 'styles of pseudo elements'
        ? above
        : (PARTS.find(([, names]) =>
            names.some((name) => node[3].includes(name)),
          )?.[0] ?? above)
    // A line has the samples of everything below it. What the lines below do not have is its own.
    if (stack.length) add(above, -count)
    add(part, count)
    stack.push({ depth, part })
  }
  return counts
}

export function printParts(file) {
  const counts = countParts(fs.readFileSync(file, 'utf8'))
  for (const [title, parts] of [
    ['styles, layout and text', LAYOUT],
    ['the call with the changes', CALL],
  ]) {
    const all = parts.reduce((sum, part) => sum + (counts[part] ?? 0), 0)
    if (all < 100) continue
    const shares = parts.map(
      (part) => `${part} ${Math.round((100 * (counts[part] ?? 0)) / all)} %`,
    )
    console.log(`${title} (${all} samples): ${shares.join(', ')}`)
  }
}
