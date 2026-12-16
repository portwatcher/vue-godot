// Packed Godot arrays as typed arrays in one copy.
//
// godot-js-runtime 0.2.0+ converts packed arrays from and to typed arrays in
// one copy (fromTypedArray / toFloat32Array). Older runtimes lack them: callers
// then take a per-point path (null here), with the same result.
type PackedReadBack = {
  toFloat32Array?: () => Float32Array
  to_byte_array?: () => { to_array_buffer?: () => ArrayBuffer }
}

/** The float components of a packed vector array (x0, y0, x1, y1, …), or null when it cannot be read. */
export function flatComponents(value: unknown): Float32Array | null {
  const packed = value as PackedReadBack | null
  if (typeof packed?.toFloat32Array === 'function') return packed.toFloat32Array()
  // One copy through a byte buffer instead of one engine call per point.
  const buffer = typeof packed?.to_byte_array === 'function' ? packed.to_byte_array().to_array_buffer?.() : undefined
  return buffer && buffer.byteLength % 8 === 0 ? new Float32Array(buffer) : null
}
