// Import this file first: the DOM part of Vue reads `document` once, when it is loaded.
import { installBrowserAPIs } from '@vue-godot/browser'
import { installDom } from '@vue-godot/dom'

installBrowserAPIs()
installDom()
