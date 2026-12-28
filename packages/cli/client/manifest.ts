/** The same types as in `src/dev/protocol.ts`, which has the comments. This program gets nothing else from there. */
export interface DevModule {
  file: string
  version: string
  script?: string
}

export interface DevManifest {
  build: string
  setup: string[]
  modules: Record<string, DevModule>
  error?: string
}
