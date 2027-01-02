// ---------------------------------------------------------------------------
// WHATWG URL implementation for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// The parser follows https://url.spec.whatwg.org/ and is checked against the
// web-platform-tests URL data. It works on whole components instead of one
// character at a time, because the runtime interprets JavaScript.
// ---------------------------------------------------------------------------

import type { GodotBlob } from './blob.js'
import { trimCodes } from './trim.js'
import { parseHost } from './url-host.js'
import { GodotURLSearchParams } from './url-search-params.js'
import { encodeUtf8, percentEncodeByte } from './utf8.js'

// ---------------------------------------------------------------------------
// Blob Object URL store — polyfills URL.createObjectURL / revokeObjectURL
// ---------------------------------------------------------------------------

let blobCounter = 0
const blobStore = new Map<string, GodotBlob>()

/**
 * Create a `blob:` URL referencing the given Blob.
 *
 * Works like `URL.createObjectURL()` in browsers. The returned URL
 * can be passed to `<Img src="...">` or resolved via `resolveObjectURL()`.
 *
 * The blob is held in memory until `revokeObjectURL()` is called.
 */
export function createObjectURL(blob: GodotBlob): string {
  const id = `blob:godot/${++blobCounter}`
  blobStore.set(id, blob)
  return id
}

/**
 * Release the in-memory reference for a blob URL created by `createObjectURL()`.
 */
export function revokeObjectURL(url: string): void {
  blobStore.delete(url)
}

/**
 * Resolve a `blob:` URL to the underlying `GodotBlob`.
 *
 * Returns `undefined` if the URL was never created or has been revoked.
 * Used internally by the texture loader.
 */
export function resolveObjectURL(url: string): GodotBlob | undefined {
  return blobStore.get(url)
}

// ---------------------------------------------------------------------------
// URL record and parser
// ---------------------------------------------------------------------------

interface UrlRecord {
  /** Scheme without the trailing colon. */
  scheme: string
  username: string
  password: string
  /** Serialized host, or `null` when the URL has no authority. */
  host: string | null
  port: string
  /** Path segments, or one string for an opaque path such as `mailto:a@b`. */
  path: string[] | string
  /** Query and fragment without their `?` / `#` prefix. */
  query: string | null
  fragment: string | null
}

const SPECIAL_PORTS: Record<string, string> = {
  'http:': '80',
  'https:': '443',
  'ws:': '80',
  'wss:': '443',
  'ftp:': '21',
  'file:': '',
}

function isSpecialScheme(scheme: string): boolean {
  return Object.prototype.hasOwnProperty.call(SPECIAL_PORTS, `${scheme}:`)
}

// Percent-encode sets, as the characters that must be encoded. Every set also
// covers lone surrogates, which become U+FFFD.
/* eslint-disable no-control-regex */
const CONTROL_SET = /[^\x20-\x7e]+/g
const FRAGMENT_SET = /[^\x21\x23-\x3b\x3d\x3f-\x5f\x61-\x7e]+/g
const QUERY_SET = /[^\x21\x24-\x3b\x3d\x3f-\x7e]+/g
const SPECIAL_QUERY_SET = /[^\x21\x24-\x26\x28-\x3b\x3d\x3f-\x7e]+/g
const PATH_SET = /[^\x21\x24-\x3b\x3d\x40-\x5d\x5f\x61-\x7a\x7c\x7e]+/g
const USERINFO_SET = /[^\x21\x24-\x2e\x30-\x39\x41-\x5a\x5f\x61-\x7a\x7e]+/g
const TAB_OR_NEWLINE = /[\t\n\r]+/g
/* eslint-enable no-control-regex */

const WINDOWS_DRIVE = /^[a-z][:|]$/i
const NORMALIZED_WINDOWS_DRIVE = /^[a-z]:$/i
const STARTS_WITH_WINDOWS_DRIVE = /^[a-z][:|](?:[/\\]|$)/i
const SINGLE_DOT = /^(?:\.|%2e)$/i
const DOUBLE_DOT = /^(?:\.|%2e){2}$/i

function isControlOrSpace(code: number): boolean {
  return code <= 0x20
}

function percentEncodeRun(run: string): string {
  const bytes = encodeUtf8(run)
  let output = ''
  for (let i = 0; i < bytes.length; i++) output += percentEncodeByte(bytes[i])
  return output
}

function percentEncode(input: string, set: RegExp): string {
  return input.replace(set, percentEncodeRun)
}

function encodeQuery(query: string, special: boolean): string {
  return percentEncode(query, special ? SPECIAL_QUERY_SET : QUERY_SET)
}

function shortenPath(record: UrlRecord): void {
  const path = record.path
  if (typeof path === 'string') return
  if (
    record.scheme === 'file' &&
    path.length === 1 &&
    NORMALIZED_WINDOWS_DRIVE.test(path[0])
  ) {
    return
  }
  path.pop()
}

function appendPath(record: UrlRecord, input: string): void {
  const path = record.path as string[]
  const isFile = record.scheme === 'file'
  const segments = input.split(isSpecialScheme(record.scheme) ? /[/\\]/ : '/')
  const last = segments.length - 1

  for (let i = 0; i <= last; i++) {
    const segment = segments[i]
    if (DOUBLE_DOT.test(segment)) {
      shortenPath(record)
      if (i === last) path.push('')
    } else if (SINGLE_DOT.test(segment)) {
      if (i === last) path.push('')
    } else if (isFile && path.length === 0 && WINDOWS_DRIVE.test(segment)) {
      path.push(`${segment[0]}:`)
    } else {
      path.push(percentEncode(segment, PATH_SET))
    }
  }
}

/** The spec's "path start state": the text that follows the authority. */
function parsePathStart(record: UrlRecord, input: string): void {
  const special = isSpecialScheme(record.scheme)
  if (input === '') {
    if (special) appendPath(record, '')
    return
  }
  appendPath(record, isSlash(input[0], special) ? input.slice(1) : input)
}

function isSlash(char: string | undefined, special: boolean): boolean {
  return char === '/' || (special && char === '\\')
}

/** Index of the first path separator, or the input length. */
function indexOfSlash(input: string, special: boolean): number {
  const index = input.search(special ? /[/\\]/ : /\//)
  return index === -1 ? input.length : index
}

/** Normalized port, or `null` when it is invalid. */
function parsePort(input: string, scheme: string): string | null {
  if (input === '') return ''
  if (!/^[0-9]+$/.test(input)) return null
  const port = parseInt(input, 10)
  if (port > 65535) return null
  return String(port) === SPECIAL_PORTS[`${scheme}:`] ? '' : String(port)
}

function splitHostAndPort(input: string): [host: string, port: string | null] {
  const match = /^((?:\[[^\]]*(?:\]|$)|[^:[])*)(?::([^]*))?$/.exec(input)
  return match ? [match[1], match[2] ?? null] : [input, null]
}

function parseHostFor(record: UrlRecord, input: string): string | null {
  const special = isSpecialScheme(record.scheme)
  const host = parseHost(input, special)
  return host === null || special ? host : percentEncode(host, CONTROL_SET)
}

/** Parse `user:pass@host:port` and the path after it. */
function parseAuthority(record: UrlRecord, input: string): boolean {
  const special = isSpecialScheme(record.scheme)
  const end = indexOfSlash(input, special)
  let authority = input.slice(0, end)

  const at = authority.lastIndexOf('@')
  if (at !== -1) {
    const credentials = authority.slice(0, at)
    authority = authority.slice(at + 1)
    if (authority === '') return false
    setCredentials(record, credentials)
  }

  const [hostInput, portInput] = splitHostAndPort(authority)
  if (hostInput === '' && (special || portInput !== null)) return false
  const host = hostInput === '' ? '' : parseHostFor(record, hostInput)
  const port = parsePort(portInput ?? '', record.scheme)
  if (host === null || port === null) return false

  record.host = host
  record.port = port
  parsePathStart(record, input.slice(end))
  return true
}

function setCredentials(record: UrlRecord, credentials: string): void {
  const colon = credentials.indexOf(':')
  record.username = percentEncode(
    colon === -1 ? credentials : credentials.slice(0, colon),
    USERINFO_SET,
  )
  record.password =
    colon === -1
      ? ''
      : percentEncode(credentials.slice(colon + 1), USERINFO_SET)
}

function copyAuthority(target: UrlRecord, source: UrlRecord): void {
  target.username = source.username
  target.password = source.password
  target.host = source.host
  target.port = source.port
}

function clonePath(path: string[] | string): string[] | string {
  return typeof path === 'string' ? path : path.slice()
}

/** Shared by relative references with and without a file scheme. */
function inheritPath(
  record: UrlRecord,
  base: UrlRecord,
  input: string,
  keepBasePath: boolean,
): void {
  record.path = clonePath(base.path)
  if (input === '') {
    // Only `?query`, `#fragment`, or nothing: the base path stays complete.
    if (record.query === null) record.query = base.query
    return
  }
  if (keepBasePath) shortenPath(record)
  else record.path = []
  appendPath(record, input)
}

function parseRelative(
  record: UrlRecord,
  base: UrlRecord,
  input: string,
): boolean {
  const special = isSpecialScheme(record.scheme)
  if (isSlash(input[0], special)) {
    if (isSlash(input[1], special)) {
      const rest = input.slice(2)
      return parseAuthority(
        record,
        special ? rest.replace(/^[/\\]+/, '') : rest,
      )
    }
    copyAuthority(record, base)
    appendPath(record, input.slice(1))
    return true
  }
  copyAuthority(record, base)
  inheritPath(record, base, input, true)
  return true
}

function parseFile(
  record: UrlRecord,
  base: UrlRecord | null,
  input: string,
): boolean {
  const fileBase = base?.scheme === 'file' ? base : null
  record.host = ''

  if (isSlash(input[0], true)) {
    if (isSlash(input[1], true)) return parseFileHost(record, input.slice(2))
    if (fileBase) {
      record.host = fileBase.host
      const drive = fileBase.path[0]
      if (
        !STARTS_WITH_WINDOWS_DRIVE.test(input.slice(1)) &&
        drive !== undefined &&
        NORMALIZED_WINDOWS_DRIVE.test(drive)
      ) {
        ;(record.path as string[]).push(drive)
      }
    }
    appendPath(record, input.slice(1))
    return true
  }

  if (fileBase) {
    record.host = fileBase.host
    inheritPath(record, fileBase, input, !STARTS_WITH_WINDOWS_DRIVE.test(input))
    return true
  }
  appendPath(record, input)
  return true
}

function parseFileHost(record: UrlRecord, input: string): boolean {
  const end = indexOfSlash(input, true)
  const hostInput = input.slice(0, end)
  if (WINDOWS_DRIVE.test(hostInput)) {
    appendPath(record, input)
    return true
  }
  if (hostInput !== '') {
    const host = parseHost(hostInput, true)
    if (host === null) return false
    record.host = host === 'localhost' ? '' : host
  }
  parsePathStart(record, input.slice(end))
  return true
}

/**
 * An address that the parser would leave as it is: no credentials, nothing to
 * encode, and a host that is no number. Nearly all addresses of an app look
 * like this, and one run of a regular expression is native code, while the
 * steps of the parser are interpreted.
 */
const PLAIN_URL =
  /^(https?):\/\/((?:[a-z0-9_-]+\.)*[a-z][a-z0-9_-]*)(?::([1-9][0-9]{0,3}))?(?:\/([\w\-.~!$&'()*+,;=:@%/|]*))?(?:\?([\w\-.~!$&()*+,;=:@%/?|[\]]*))?(?:#([\w\-.~!$&'()*+,;=:@%/?]*))?$/
const HAS_DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i

function parsePlainUrl(source: string): UrlRecord | null {
  const match = PLAIN_URL.exec(source)
  if (!match) return null
  const [, scheme, host, port = '', path = '', query, fragment] = match
  // The labels of an IDN have rules of their own.
  if (host.includes('xn--') || HAS_DOT_SEGMENT.test(path)) return null
  return {
    scheme,
    username: '',
    password: '',
    host,
    port: port === SPECIAL_PORTS[`${scheme}:`] ? '' : port,
    path: path.split('/'),
    query: query ?? null,
    fragment: fragment ?? null,
  }
}

function parseUrl(source: string, base: UrlRecord | null): UrlRecord | null {
  return parsePlainUrl(source) ?? parseAnyUrl(source, base)
}

function parseAnyUrl(source: string, base: UrlRecord | null): UrlRecord | null {
  let input = trimCodes(source, isControlOrSpace).replace(TAB_OR_NEWLINE, '')

  const schemeMatch = /^([a-z][a-z0-9+\-.]*):/i.exec(input)
  const record: UrlRecord = {
    scheme: schemeMatch ? schemeMatch[1].toLowerCase() : (base?.scheme ?? ''),
    username: '',
    password: '',
    host: null,
    port: '',
    path: [],
    query: null,
    fragment: null,
  }
  if (schemeMatch) input = input.slice(schemeMatch[0].length)
  const special = isSpecialScheme(record.scheme)

  const hash = input.indexOf('#')
  if (hash !== -1) {
    record.fragment = percentEncode(input.slice(hash + 1), FRAGMENT_SET)
    input = input.slice(0, hash)
  }
  const question = input.indexOf('?')
  if (question !== -1) {
    record.query = encodeQuery(input.slice(question + 1), special)
    input = input.slice(0, question)
  }

  if (!schemeMatch) {
    if (!base) return null
    if (typeof base.path === 'string') {
      if (input !== '' || question !== -1 || hash === -1) return null
      record.path = base.path
      record.query = base.query
      return record
    }
    const ok =
      base.scheme === 'file'
        ? parseFile(record, base, input)
        : parseRelative(record, base, input)
    return ok ? record : null
  }

  let ok = true
  if (record.scheme === 'file') {
    ok = parseFile(record, base, input)
  } else if (special) {
    ok =
      base?.scheme === record.scheme && !input.startsWith('//')
        ? parseRelative(record, base, input)
        : parseAuthority(record, input.replace(/^[/\\]+/, ''))
  } else if (input.startsWith('//')) {
    ok = parseAuthority(record, input.slice(2))
  } else if (input[0] === '/') {
    appendPath(record, input.slice(1))
  } else {
    record.path = percentEncode(
      question !== -1 || hash !== -1 ? input.replace(/ $/, '%20') : input,
      CONTROL_SET,
    )
  }
  return ok ? record : null
}

/** The query with its `?`, because `URLSearchParams` removes one. */
function searchOf(record: UrlRecord): string {
  return record.query ? `?${record.query}` : ''
}

function serializePath(record: UrlRecord): string {
  const path = record.path
  if (typeof path === 'string') return path
  return path.length === 0 ? '' : `/${path.join('/')}`
}

function serializeHost(record: UrlRecord): string {
  if (record.host === null) return ''
  return record.port === '' ? record.host : `${record.host}:${record.port}`
}

function serializeUrl(record: UrlRecord): string {
  let output = `${record.scheme}:`
  if (record.host !== null) {
    output += '//'
    if (record.username !== '' || record.password !== '') {
      output += record.username
      if (record.password !== '') output += `:${record.password}`
      output += '@'
    }
    output += serializeHost(record)
  } else if (
    typeof record.path !== 'string' &&
    record.path.length > 1 &&
    record.path[0] === ''
  ) {
    // Without this, the path `//x` would read back as an authority.
    output += '/.'
  }
  output += serializePath(record)
  if (record.query !== null) output += `?${record.query}`
  if (record.fragment !== null) output += `#${record.fragment}`
  return output
}

/**
 * WHATWG `URL`.
 *
 * Invalid input throws a `TypeError`, as in browsers. `searchParams` is live:
 * a change to it updates the URL and the other way round.
 */
export class GodotURL {
  private _record: UrlRecord
  /** Only when somebody asks. Most addresses are only joined or compared. */
  private _searchParams: GodotURLSearchParams | null = null

  constructor(url: string | GodotURL, base?: string | GodotURL) {
    const record = parseWithBase(url, base)
    if (!record) {
      throw new TypeError(`Failed to construct 'URL': Invalid URL: ${url}`)
    }
    this._record = record
  }

  get searchParams(): GodotURLSearchParams {
    if (!this._searchParams) {
      this._searchParams = new GodotURLSearchParams(searchOf(this._record))
      this._searchParams._setChangeCallback((query) => {
        this._record.query = query === '' ? null : query
      })
    }
    return this._searchParams
  }

  /** Parse a URL, or return `null` when it is invalid. */
  static parse(
    url: string | GodotURL,
    base?: string | GodotURL,
  ): GodotURL | null {
    try {
      return new GodotURL(url, base)
    } catch {
      return null
    }
  }

  static canParse(url: string | GodotURL, base?: string | GodotURL): boolean {
    return parseWithBase(url, base) !== null
  }

  static createObjectURL = createObjectURL
  static revokeObjectURL = revokeObjectURL

  get href(): string {
    return serializeUrl(this._record)
  }

  set href(value: string) {
    const record = parseUrl(String(value), null)
    if (!record) throw new TypeError(`Invalid URL: ${value}`)
    this._record = record
    this._syncSearchParams()
  }

  get origin(): string {
    const { scheme, path } = this._record
    if (scheme === 'blob') {
      const inner = typeof path === 'string' ? parseUrl(path, null) : null
      return inner && /^https?$/.test(inner.scheme)
        ? `${inner.scheme}://${serializeHost(inner)}`
        : 'null'
    }
    return scheme !== 'file' && isSpecialScheme(scheme)
      ? `${scheme}://${serializeHost(this._record)}`
      : 'null'
  }

  get protocol(): string {
    return `${this._record.scheme}:`
  }

  set protocol(value: string) {
    const match = /^([a-z][a-z0-9+\-.]*)(?::|$)/i.exec(cleanSetterInput(value))
    if (!match) return
    const record = this._record
    const scheme = match[1].toLowerCase()
    if (isSpecialScheme(scheme) !== isSpecialScheme(record.scheme)) return
    if (
      scheme === 'file' &&
      (record.username !== '' || record.password !== '' || record.port !== '')
    ) {
      return
    }
    if (record.scheme === 'file' && record.host === '') return
    record.scheme = scheme
    record.port = parsePort(record.port, scheme) ?? ''
  }

  get username(): string {
    return this._record.username
  }

  set username(value: string) {
    if (this._cannotHaveCredentials()) return
    this._record.username = percentEncode(String(value), USERINFO_SET)
  }

  get password(): string {
    return this._record.password
  }

  set password(value: string) {
    if (this._cannotHaveCredentials()) return
    this._record.password = percentEncode(String(value), USERINFO_SET)
  }

  get host(): string {
    return serializeHost(this._record)
  }

  set host(value: string) {
    this._setHost(value, true)
  }

  get hostname(): string {
    return this._record.host ?? ''
  }

  set hostname(value: string) {
    this._setHost(value, false)
  }

  get port(): string {
    return this._record.port
  }

  set port(value: string) {
    if (this._cannotHaveCredentials()) return
    const input = cleanSetterInput(value)
    const digits = /^[0-9]*/.exec(input)?.[0] ?? ''
    if (digits === '' && String(value) !== '') return
    const port = parsePort(digits, this._record.scheme)
    if (port !== null) this._record.port = port
  }

  get pathname(): string {
    return serializePath(this._record)
  }

  set pathname(value: string) {
    const record = this._record
    if (typeof record.path === 'string') return
    record.path = []
    const input = cleanSetterInput(value)
    if (input === '' && record.host === null) {
      record.path.push('')
      return
    }
    parsePathStart(record, input)
  }

  get search(): string {
    return searchOf(this._record)
  }

  set search(value: string) {
    const input = cleanSetterInput(value)
    this._record.query =
      input === ''
        ? null
        : encodeQuery(
            input.replace(/^\?/, ''),
            isSpecialScheme(this._record.scheme),
          )
    this._syncSearchParams()
  }

  get hash(): string {
    return this._record.fragment ? `#${this._record.fragment}` : ''
  }

  set hash(value: string) {
    const input = cleanSetterInput(value)
    this._record.fragment =
      input === '' ? null : percentEncode(input.replace(/^#/, ''), FRAGMENT_SET)
  }

  toString(): string {
    return this.href
  }

  toJSON(): string {
    return this.href
  }

  get [Symbol.toStringTag](): string {
    return 'URL'
  }

  private _cannotHaveCredentials(): boolean {
    const { host, scheme } = this._record
    return host === null || host === '' || scheme === 'file'
  }

  private _setHost(value: string, withPort: boolean): void {
    const record = this._record
    if (typeof record.path === 'string') return
    const special = isSpecialScheme(record.scheme)
    const input = cleanSetterInput(value)
    const authority = input.slice(0, authorityLength(input, special))
    const [hostInput, portInput] = splitHostAndPort(authority)

    if (hostInput === '') {
      if (record.scheme !== 'file' && special) return
      if (portInput !== null) return
      if (
        record.username !== '' ||
        record.password !== '' ||
        record.port !== ''
      )
        return
      record.host = ''
      return
    }
    // The hostname setter rejects a port; the file scheme has none.
    if (portInput !== null && (!withPort || record.scheme === 'file')) return

    const host = parseHostFor(record, hostInput)
    if (host === null) return
    record.host = record.scheme === 'file' && host === 'localhost' ? '' : host

    const digits = /^[0-9]+/.exec(portInput ?? '')?.[0]
    if (digits !== undefined) {
      const port = parsePort(digits, record.scheme)
      if (port !== null) record.port = port
    }
  }

  private _syncSearchParams(): void {
    this._searchParams?._replaceFromString(searchOf(this._record))
  }
}

function authorityLength(input: string, special: boolean): number {
  const index = input.search(special ? /[/\\?#]/ : /[/?#]/)
  return index === -1 ? input.length : index
}

function cleanSetterInput(value: unknown): string {
  return String(value).replace(TAB_OR_NEWLINE, '')
}

function parseWithBase(
  url: string | GodotURL,
  base: string | GodotURL | undefined,
): UrlRecord | null {
  if (base === undefined) return parseUrl(String(url), null)
  const baseRecord = parseUrl(String(base), null)
  return baseRecord && parseUrl(String(url), baseRecord)
}
