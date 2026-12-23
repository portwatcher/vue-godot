// The order that an app needs: the browser APIs, then the DOM, then Vue.
import { installBrowserAPIs } from '../../browser/dist/index.js'

installBrowserAPIs()
