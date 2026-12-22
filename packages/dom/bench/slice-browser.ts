import { runScenario } from './scenario'

Object.assign(globalThis, { runSlice: () => runScenario(document, (element) => element.click()) })
