import type { Label, Node } from 'godot'
import { onFrame } from './frames'
import { findSlider, startTour } from './tour'

const SECONDS = 11
const START_WEIGHT = 70

/** Runs the tour and looks at what it left. */
export function runSmoke(root: Node): void {
  startTour(root)
  let time = 0
  onFrame((delta) => {
    time += delta
    if (time < SECONDS) return
    const texts = root.find_children('*', 'Label', true, false)
    const shown = Array.from({ length: Number(texts.size()) }, (_, index) => (texts.get(index) as Label).text)
    const weight = findSlider(root).value
    const missing = ['Trip: 1', 'Oceans, clouds and you', `${weight} kg on Earth is`, `${weight} kg`].filter((text) => !shown.includes(text))
    const passed = weight !== START_WEIGHT && !missing.length
    if (passed) console.log('[vue-godot-smoke] planets-demo passed')
    else console.error(`planets-demo: weight ${weight}, missing ${missing.join(' | ')} in ${shown.join(' | ')}`)
    root.get_tree().quit(passed ? 0 : 1)
  })
}
