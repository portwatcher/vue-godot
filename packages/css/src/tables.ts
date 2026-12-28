/** Loads the tables that `@vue-godot/css/vite` writes into the code of an app. Runs only inside Godot. */
import { Marshalls } from 'godot'
import type { SurfaceHost } from './host.js'

/** Two compiled tables as base64. */
export interface Tables {
  /** What HTML elements look like without any CSS. */
  userAgent: string
  author: string
}

const bytesOf = (text: string): Uint8Array => new Uint8Array(Marshalls.base64_to_raw(text).to_array_buffer())

export function loadTables(host: SurfaceHost, { userAgent, author }: Tables): void {
  host.loadTable(bytesOf(userAgent), 'user-agent')
  host.loadTable(bytesOf(author))
}
