/**
 * How a failed image source appears in warnings: remote URLs as origin and
 * path (a query or fragment may carry a signature), data URIs by their MIME
 * type only, other sources as given.
 */
export function describeImageSourceForLog(src: string): string {
  if (/^https?:\/\//i.test(src)) return src.split(/[?#]/, 1)[0]
  if (/^data:/i.test(src)) {
    const mime = /^data:([^;,]*)/i.exec(src)?.[1]
    return `a data: URI (${mime || 'no type'})`
  }
  if (/^blob:/i.test(src)) return 'a blob: URL'
  return src
}

/** Remove the query and fragment of every http(s) URL in a message. */
export function redactUrlQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#'"<>]+)[?#][^\s'"<>]*/gi, '$1')
}
