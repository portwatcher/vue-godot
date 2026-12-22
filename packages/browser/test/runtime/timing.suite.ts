import * as api from '@vue-godot/browser'
import { check } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

const frame = () =>
  new Promise((resolve) => api.requestAnimationFrame(resolve))

export default createSuite(() => [
  [
    'timers do not fire early after a slow frame',
    async () => {
      const times: number[] = []
      // The slow frame is not always the one that Godot takes off, so try often.
      for (let round = 0; round < 24; round++) {
        const delay = [20, 50, 100][round % 3]
        await frame()
        const busyUntil = Date.now() + 40
        while (Date.now() < busyUntil);
        // Godot takes the length of the slow frame off a timer that starts now.
        await frame()
        const start = api.performance.now()
        await new Promise((resolve) => api.setTimeout(resolve, delay))
        const elapsed = api.performance.now() - start
        times.push(elapsed - delay)
      }
      const [earliest] = times.sort((a, b) => a - b)
      check(earliest >= -1, `${-earliest} ms early`)
      return `${earliest.toFixed(1)} to ${times[times.length - 1].toFixed(1)} ms late`
    },
  ],
])
