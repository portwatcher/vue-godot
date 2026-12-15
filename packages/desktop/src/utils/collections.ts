// Read Godot Array / Packed*Array wrappers (or plain arrays) as JS arrays.
export function toList<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[]
  if (typeof value !== 'object' || value === null) return []
  const record = value as Record<string | number, unknown>
  const size = record['size']
  if (typeof size !== 'function') return []
  const count = Math.max(0, Math.trunc(Number(size.call(value))))
  const getter = record['get']
  const items: T[] = []
  for (let index = 0; index < count; index++) {
    items.push((typeof getter === 'function' ? getter.call(value, index) : record[index]) as T)
  }
  return items
}
