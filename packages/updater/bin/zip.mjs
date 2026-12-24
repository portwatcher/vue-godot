// Reads and writes ZIP files without a dependency. Enough for an APK and for a pack: no ZIP64, no
// encryption. The output has no dates, so the same files give the same bytes.
import zlib from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const DEFLATED = 8
// 1980-01-01, the first date that a ZIP can hold.
const DATE = 0x21
const UTF8 = 0x800

export function readZip(buffer) {
  // The end record is at the end, before a comment of at most 64 KiB.
  let end = buffer.length - 22
  const stop = Math.max(0, end - 0xffff)
  while (end >= stop && buffer.readUInt32LE(end) !== END) end--
  if (end < stop) throw new Error('Not a ZIP file')
  const files = new Map()
  let at = buffer.readUInt32LE(end + 16)
  for (let left = buffer.readUInt16LE(end + 10); left > 0; left--) {
    if (buffer.readUInt32LE(at) !== CENTRAL) throw new Error('Damaged ZIP file')
    const method = buffer.readUInt16LE(at + 10)
    const crc = buffer.readUInt32LE(at + 16)
    const compressed = buffer.readUInt32LE(at + 20)
    const nameLength = buffer.readUInt16LE(at + 28)
    const local = buffer.readUInt32LE(at + 42)
    const name = buffer.toString('utf-8', at + 46, at + 46 + nameLength)
    files.set(name, () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
      const raw = buffer.subarray(start, start + compressed)
      if (method !== 0 && method !== DEFLATED) throw new Error(`${name}: compression ${method} is not supported`)
      const data = method === DEFLATED ? zlib.inflateRawSync(raw) : raw
      if (zlib.crc32(data) !== crc) throw new Error(`${name} is damaged`)
      return data
    })
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32)
  }
  return files
}

/** `files` is a list of [name, data]. */
export function writeZip(files) {
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name)
    const packed = zlib.deflateRawSync(data, { level: 9 })
    const method = packed.length < data.length ? DEFLATED : 0
    const body = method === DEFLATED ? packed : data
    // The fields that both records share, from "version needed" to "extra length".
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(UTF8, 2)
    shared.writeUInt16LE(method, 4)
    shared.writeUInt16LE(DATE, 8)
    shared.writeUInt32LE(zlib.crc32(data), 10)
    shared.writeUInt32LE(body.length, 14)
    shared.writeUInt32LE(data.length, 18)
    shared.writeUInt16LE(nameBytes.length, 22)
    const local = Buffer.alloc(4)
    local.writeUInt32LE(LOCAL)
    parts.push(local, shared, nameBytes, body)
    const central = Buffer.alloc(6)
    central.writeUInt32LE(CENTRAL)
    central.writeUInt16LE(20, 4)
    const rest = Buffer.alloc(14)
    rest.writeUInt32LE(offset, 10)
    directory.push(central, shared, rest, nameBytes)
    offset += 30 + nameBytes.length + body.length
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(END)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(size, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...directory, end])
}
