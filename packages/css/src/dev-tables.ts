/** What `tables.ts` does, for an app that `vue-godot dev` updates: a page that is open gets the new tables too. */
import type { SurfaceHost } from './host.js'
import { loadTables, type Tables } from './tables.js'

interface ClearableControl {
  clear_tables(): void
}

/** The tables of each module of the Vite plugin. */
const sheets = new Map<string, Tables>()
/** The modules that gave a host its tables, in their order. */
const hosts = new Map<SurfaceHost, string[]>()

function forgetClosed(): void {
  for (const host of hosts.keys()) if (host.isGone) hosts.delete(host)
}

export function loadSheet(name: string, host: SurfaceHost): void {
  forgetClosed()
  hosts.set(host, [...(hosts.get(host) ?? []), name])
  loadTables(host, sheets.get(name)!)
}

/** Returns false when the add-on is too old for new tables on an open page. */
export function setSheet(name: string, tables: Tables): boolean {
  const isFirst = !sheets.has(name)
  sheets.set(name, tables)
  if (isFirst) return true
  forgetClosed()
  for (const [host, names] of hosts) {
    if (!names.includes(name)) continue
    if (!host.control.has_method('clear_tables')) return false
    ;(host.control as unknown as ClearableControl).clear_tables()
    for (const loaded of names) loadTables(host, sheets.get(loaded)!)
  }
  return true
}
