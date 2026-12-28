/** The modules of `@vue-godot/css/vite`. Add `/// <reference types="@vue-godot/css/client" />` to a file such as `env.d.ts`. */
declare module 'virtual:vue-godot-css' {
  /** Loads the defaults of HTML and the CSS that the app imports. */
  const loadStyles: (host: import('./dist/host.js').SurfaceHost) => void
  export default loadStyles
}

declare module '*?table' {
  /** Loads the defaults of HTML and the CSS of this file. */
  const loadStyles: (host: import('./dist/host.js').SurfaceHost) => void
  export default loadStyles
}
