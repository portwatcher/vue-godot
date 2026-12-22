/** Scheme and host are case-insensitive; the rest of a URL is not. */
function normalize(url: string): string {
  const origin = /^[a-z][a-z0-9+.-]*:(\/\/[^/?#]*)?/i.exec(url)?.[0]
  return origin === undefined
    ? url
    : origin.toLowerCase() + url.slice(origin.length)
}

/**
 * Does `url` belong to `prefix`? The prefix ends at a boundary: a prefix
 * `https://example.com/auth` matches `/auth`, `/auth/done` and `/auth?code=1`,
 * but not `/authority`, and never `https://example.com.other.org`.
 */
export function matchesRedirectPrefix(url: string, prefix: string): boolean {
  const target = normalize(url)
  const start = normalize(prefix)
  if (start === '' || !target.startsWith(start)) return false
  if (/[/?#=&]$/.test(start) || target.length === start.length) return true
  return /[/?#]/.test(target[start.length])
}
