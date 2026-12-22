// The app has no server and loads its script as a whole, as inside Godot.
export default {
  ssr: false,
  compatibilityDate: '2026-01-01',
  telemetry: false,
  experimental: { appManifest: false, entryImportMap: false },
  vite: { build: { modulePreload: { polyfill: false } } },
}
