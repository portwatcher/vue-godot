import { getDeviceModelName, getOSVersion } from '@vue-godot/device/system'
import { FileAccess } from 'godot'
import { report } from '../report'

export type Verdict = 'pass' | 'fail' | 'skipped'

export interface Entry {
  verdict: Verdict
  data?: Record<string, unknown>
}

export interface Results {
  next: number
  entries: Record<string, Entry>
}

export const RESULTS_PATH = 'user://phone-test.json'

/** The results of the last run, so that a test goes on after Android ended the app. */
export function loadResults(): Results {
  const text = FileAccess.file_exists(RESULTS_PATH) ? FileAccess.get_file_as_string(RESULTS_PATH) : ''
  if (!text) return { next: 0, entries: {} }
  const { next, entries } = JSON.parse(text) as Results
  return { next, entries }
}

export function toJson({ next, entries }: Results): string {
  return `${JSON.stringify({ model: getDeviceModelName(), android: getOSVersion(), next, entries }, null, 2)}\n`
}

/** Keep the results in the app's own folder and write the new one to the log. */
export function storeResult(results: Results, id: string, entry: Entry): void {
  results.entries[id] = entry
  storeResults(results)
  report('phone-test', { step: id, ...entry })
}

export function storeResults(results: Results): void {
  const file = FileAccess.open(RESULTS_PATH, FileAccess.ModeFlags.WRITE)
  file?.store_string(toJson(results))
  file?.close()
}
