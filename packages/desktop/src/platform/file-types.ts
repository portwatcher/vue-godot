// Names of files and their MIME types. The file dialogs of the systems filter
// by the end of the name, and HTML's `accept` can also name types.

/** The types that apps ask for, as browsers know them. The usual ending is the first one. */
const ENDINGS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries({
  'image/apng': 'apng',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jpeg': 'jpg jpeg jfif pjpeg pjp',
  'image/png': 'png',
  'image/svg+xml': 'svg svgz',
  'image/tiff': 'tif tiff',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/midi': 'mid midi',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg oga opus',
  'audio/wav': 'wav',
  'audio/webm': 'weba',
  'video/3gpp': '3gp',
  'video/mp4': 'mp4 m4v',
  'video/mpeg': 'mpg mpeg',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'text/calendar': 'ics',
  'text/css': 'css',
  'text/csv': 'csv',
  'text/html': 'html htm',
  'text/javascript': 'js mjs',
  'text/markdown': 'md markdown',
  'text/plain': 'txt text log',
  'text/vcard': 'vcf',
  'text/xml': 'xml',
  'font/otf': 'otf',
  'font/ttf': 'ttf',
  'font/woff': 'woff',
  'font/woff2': 'woff2',
  'model/gltf+json': 'gltf',
  'model/gltf-binary': 'glb',
  'application/epub+zip': 'epub',
  'application/gzip': 'gz tgz',
  'application/json': 'json',
  'application/msword': 'doc',
  'application/pdf': 'pdf',
  'application/rtf': 'rtf',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.rar': 'rar',
  'application/wasm': 'wasm',
  'application/x-7z-compressed': '7z',
  'application/x-tar': 'tar',
  'application/yaml': 'yaml yml',
  'application/zip': 'zip',
}).map(([type, endings]) => [type, endings.split(' ')]))

/** Other names that pages use for these types. */
const SYNONYMS: ReadonlyMap<string, string> = new Map(Object.entries({
  'application/javascript': 'text/javascript',
  'application/x-zip-compressed': 'application/zip',
  'application/xml': 'text/xml',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'image/jpg': 'image/jpeg',
  'image/vnd.microsoft.icon': 'image/x-icon',
}))

const TYPES = new Map([...ENDINGS].flatMap(([type, endings]) => endings.map((ending): [string, string] => [ending, type])))

/** The MIME type of a file name. Empty when it is not known, as in a browser. */
export function typeOfFileName(name: string): string {
  return TYPES.get(/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '') ?? ''
}

export interface AcceptedFiles {
  /** The endings that a dialog can filter by, without the dot. Null when it has to show all files. */
  readonly endings: readonly string[] | null
  matches(name: string): boolean
}

/** Reads the `accept` of an HTML file field: MIME types, `image/*` and endings with a dot, separated by commas. */
export function parseAccept(accept: string): AcceptedFiles {
  const entries = accept.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean).map((entry) => SYNONYMS.get(entry) ?? entry)
  const endingsOf = (entry: string): readonly string[] => {
    // Files of one type have several endings, and the systems treat them as one.
    if (entry.startsWith('.')) return [entry.slice(1), ...(ENDINGS.get(typeOfFileName(entry)) ?? [])]
    if (entry.endsWith('/*')) return [...TYPES].filter(([, type]) => type.startsWith(entry.slice(0, -1))).map(([ending]) => ending)
    return ENDINGS.get(entry) ?? []
  }
  const found = entries.map(endingsOf)
  return {
    // One type that is not known would hide the files that the app asks for.
    endings: found.length > 0 && found.every((endings) => endings.length > 0) ? [...new Set(found.flat())] : null,
    matches(name) {
      const type = typeOfFileName(name)
      return entries.length === 0 || entries.some((entry) => {
        if (entry === '*/*') return true
        if (entry.startsWith('.')) return name.toLowerCase().endsWith(entry) || (type !== '' && type === typeOfFileName(entry))
        if (entry.endsWith('/*')) return type.startsWith(entry.slice(0, -1))
        // A type that is not known cannot be compared.
        return type === entry || (type === '' && !ENDINGS.has(entry))
      })
    },
  }
}
