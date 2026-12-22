import { FileAccess } from 'godot'

interface FetchAnswer {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  arrayBuffer(): Promise<ArrayBuffer>
}

/** An address has spaces and other letters percent-encoded, but a path of Godot has not. */
export function localPath(url: string): string {
  if (!/^(res|user):/.test(url)) return url
  try {
    return decodeURIComponent(url)
  } catch {
    return url // A file name with a plain percent sign.
  }
}

export function readFile(path: string): Uint8Array | null {
  const bytes = FileAccess.get_file_as_bytes(path)
  return bytes.size() ? new Uint8Array(bytes.to_array_buffer()) : null
}

/** `control` is the `Cache-Control` header. */
export async function download(url: string): Promise<{ bytes: Uint8Array; control: string }> {
  const response = await (globalThis as unknown as { fetch(url: string): Promise<FetchAnswer> }).fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return { bytes: new Uint8Array(await response.arrayBuffer()), control: response.headers.get('cache-control') ?? '' }
}

export const hasBytes = (bytes: Uint8Array, at: number, ...values: number[]): boolean => values.every((value, index) => bytes[at + index] === value)
