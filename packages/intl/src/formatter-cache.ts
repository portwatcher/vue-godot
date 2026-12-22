const formatters = new Map<string, unknown>()

/** `toLocaleString` often runs in lists, so its formatters are kept. */
export function cached<T>(
  kind: string,
  locales: unknown,
  options: unknown,
  create: () => T,
): T {
  const key = `${kind}|${String(locales)}|${options === undefined ? '' : JSON.stringify(options)}`
  let value = formatters.get(key) as T | undefined
  if (value === undefined) {
    if (formatters.size >= 100) formatters.clear()
    formatters.set(key, (value = create()))
  }
  return value
}

/** After a change to the locale data or to a default. */
export function clearFormatters(): void {
  formatters.clear()
}
