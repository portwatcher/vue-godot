import type { Label, Node } from 'godot'
import { onFrame } from './frames'
import { findSlider, startTour } from './tour'

const SECONDS = 11

/** Runs the tour and looks at what it left. */
export function runSmoke(root: Node): void {
  startTour(root)
  let time = 0
  onFrame((delta) => {
    time += delta
    if (time < SECONDS) return
    const texts = root.find_children('*', 'Label', true, false)
    const shown = Array.from({ length: texts.size() }, (_, index) => (texts.get(index) as Label).text)
    const weight = findSlider(root).value
    const wrong = ['Trip: 1', 'Oceans, clouds and you', `${weight} kg on Earth is`, `${weight} kg`].filter((text) => !shown.includes(text))
    if (weight === 70 || wrong.length) console.error(`planets-demo: weight ${weight}, missing ${wrong.join(' | ')} in ${shown.join(' | ')}`)
    else console.log('[vue-godot-smoke] planets-demo passed')
    root.get_tree().quit(wrong.length ? 1 : 0)
  })
}
