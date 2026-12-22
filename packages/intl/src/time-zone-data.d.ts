declare const data: {
  /** The IANA version. */
  version: string
  /** Lines of `names;offsets;type sequence;transitions;rule`. */
  zones: string
  /** Lines of `metazone zone zone …`. */
  metazones: string
  /** Lines of `zone metazone end metazone end …`, in hours since 1970. */
  metazoneHistory: string
  /** Lines of `old-name current-name`. */
  aliases: string
}
export default data
