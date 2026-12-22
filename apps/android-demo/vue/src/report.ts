import { ref } from 'vue'

/** The last results, shown at the bottom of the app. */
export const reports = ref<string[]>([])

/** Show a result and write it to the log, where scripts/proof-android.mjs reads it. */
export function report(name: string, data: Record<string, unknown> = {}): void {
  console.log(`[android-demo] ${JSON.stringify({ name, ...data })}`)
  reports.value = [`${name} ${JSON.stringify(data)}`, ...reports.value].slice(0, 6)
}
