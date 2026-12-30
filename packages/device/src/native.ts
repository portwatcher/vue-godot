// Tools for packages that connect a native add-on to this package
// (@vue-godot/desktop, @vue-godot/android, @vue-godot/ios). Apps do not need them.
export {
  readBoolean,
  readField,
  readNumber,
  readString,
} from './utils/variant.js'
export { createSerialQueue } from './utils/serialQueue.js'
export { connectSignal } from './utils/signals.js'
export {
  getSceneTree,
  scheduler,
  setScheduler,
} from './utils/scheduler.js'
export type { Scheduler } from './utils/scheduler.js'
