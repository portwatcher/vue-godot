// Minimal HTTP/1.1 pieces for the loopback redirect receiver. Pure functions.

export const MAX_REQUEST_HEAD_BYTES = 8192

export interface ParsedRequestHead {
  method: string
  target: string
  path: string
  /** Query string without the leading "?". */
  query: string
  version: string
  /** Lower-case header names; the first value of a repeated header wins. */
  headers: Record<string, string>
}

export function findHeadEnd(buffer: string): number {
  return buffer.indexOf('\r\n\r\n')
}

export function parseRequestHead(head: string): ParsedRequestHead | null {
  const lines = head.split('\r\n')
  const requestLine = lines[0]?.split(' ') ?? []
  if (requestLine.length !== 3) return null
  const [method, target, version] = requestLine
  if (!/^[A-Z]+$/.test(method) || !/^HTTP\/1\.[01]$/.test(version) || !target.startsWith('/')) return null
  const headers: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon <= 0) return null
    const name = line.slice(0, colon).trim().toLowerCase()
    if (!(name in headers)) headers[name] = line.slice(colon + 1).trim()
  }
  const hashless = target.split('#')[0]
  const questionMark = hashless.indexOf('?')
  return {
    method,
    target,
    path: questionMark === -1 ? hashless : hashless.slice(0, questionMark),
    query: questionMark === -1 ? '' : hashless.slice(questionMark + 1),
    version,
    headers,
  }
}

/** RFC 8252 §8.3: the browser must address the literal loopback IP and port. */
export function isAllowedHost(hostHeader: string | undefined, host: string, port: number): boolean {
  if (!hostHeader) return false
  const expected = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  return hostHeader.toLowerCase() === expected.toLowerCase()
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

export function renderPage(title: string, message: string): string {
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>body{font:16px -apple-system,system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f6f7;color:#1d1d1f}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.4rem}</style>',
    `</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`,
  ].join('')
}

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  302: 'Found',
  400: 'Bad Request',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  431: 'Request Header Fields Too Large',
}

export function formatResponse(status: number, headers: ReadonlyArray<readonly [string, string]>, body: string, bodyBytes: number): string {
  const lines = [`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Status'}`]
  const all: Array<readonly [string, string]> = [
    ['Cache-Control', 'no-store'],
    ['Referrer-Policy', 'no-referrer'],
    ['X-Content-Type-Options', 'nosniff'],
    ['Connection', 'close'],
    ['Content-Length', String(bodyBytes)],
    ...headers,
  ]
  for (const [name, value] of all) lines.push(`${name}: ${value.replace(/[\r\n]/g, '')}`)
  return `${lines.join('\r\n')}\r\n\r\n${body}`
}
