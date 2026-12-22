// `import '@vue-godot/browser/register'` installs every browser API as a side
// effect. Import it before libraries that read globals while they load: ES
// module imports run before any `installBrowserAPIs()` call in the same file.
import { installBrowserAPIs } from './install.js'

installBrowserAPIs()
