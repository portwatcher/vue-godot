declare const data: {
  /** The CLDR version of all data. */
  cldr: string
  /** Currency codes by their number of fraction digits, when it is not 2. */
  currencyDigits: Record<string, string>
  /** Characters with one primary weight on each line, in the root order. */
  collation: string
}
export default data
