/**
 * Remove the characters that `isTrimmed` accepts from both ends. A regular
 * expression for this takes quadratic time on a long run inside the text.
 */
export function trimCodes(
  text: string,
  isTrimmed: (code: number) => boolean,
): string {
  let start = 0
  let end = text.length
  while (start < end && isTrimmed(text.charCodeAt(start))) start++
  while (end > start && isTrimmed(text.charCodeAt(end - 1))) end--
  return text.slice(start, end)
}
