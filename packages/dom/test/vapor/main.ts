import { createPage } from 'bench-app'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from './App.vue'
import Async from './Async.vue'
import Field from './Field.vue'
import Home from './Home.vue'
import Legacy from './Legacy.vue'
import List from './List.vue'
import { entries } from './log'
import Pending from './Pending.vue'

export { entries }
/** The names of the Vapor components. */
export const compiled = Object.entries({ App, Async, Field, Home, Legacy, List, Pending }).filter(([, component]) => '__vapor' in component).map(([name]) => name)

export async function start(root: Element): Promise<() => void> {
  const routes = [{ path: '/', component: Home }, { path: '/list', component: List }, { path: '/async', component: Async }]
  const router = createRouter({ history: createMemoryHistory(), routes })
  await router.push('/')
  const app = createPage(App, {})
  app.use(router)
  app.mount(root)
  return () => app.unmount()
}
