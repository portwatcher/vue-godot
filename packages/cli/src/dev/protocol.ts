/**
 * What `vue-godot dev` writes and the client in the app reads. The client has a copy of these types in
 * `client/manifest.ts`, because it is a program of its own; `test/dev.test.mjs` compares the two.
 */

/** One module of the app. */
export interface DevModule {
  /** Its script, below the folder of the manifest. */
  file: string
  /** A hash of the code. */
  version: string
  /** A hash of a component without its template. Two versions with the same one differ only in what they draw. */
  script?: string
}

export interface DevManifest {
  /** Another one for each change. */
  build: string
  /** Modules that run before everything else. */
  setup: string[]
  modules: Record<string, DevModule>
  /** Why the newest code is not in `modules`. */
  error?: string
}

/** Names inside the folder of the manifest. */
export const DEV_FILES = { manifest: 'manifest.json', build: 'build.txt', client: 'client', modules: 'modules' } as const

/** The folder in the output folder of the app. */
export const DEV_FOLDER = 'dev'

/** Scripts that the app gets from the engine or the project: the client calls `require` for them. */
export const EXTERNAL_PREFIX = 'external:'

/** The address of the part of Vite in a page. The client has its own. */
export const VITE_CLIENT = '/@vite/client'

/** The first words of a stub. `vue-godot doctor` and the export check look for them. */
export const STUB_MARK = 'Written by `vue-godot dev`'
