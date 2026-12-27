import { type DevBuild, startDevServer } from './server.js'

/** `vue-godot dev`. */
export async function runDev(config: string): Promise<void> {
  let last: DevBuild['manifest'] | undefined
  const server = await startDevServer({
    config,
    onBuild({ manifest, time }) {
      const { modules, error } = manifest
      const changed = Object.keys(modules).filter((url) => modules[url].version !== last?.modules[url]?.version)
      // Vite has the error on the terminal already.
      if (!error) {
        const what = !last || last.error === undefined && changed.length === 0 ? 'ready' : changed.map((url) => url.replace(/\?.*$/, '')).join(', ')
        console.log(`[vue-godot] ${what} (${time.toFixed(0)} ms)`)
        if (!last) console.log('[vue-godot] Start the app in Godot, and save a file to see the change. Ctrl+C ends this.')
      }
      last = manifest
    },
  })
  const stop = (): void => void server.close().finally(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
