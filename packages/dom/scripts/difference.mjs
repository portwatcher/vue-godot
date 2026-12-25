/** The part of `text` around the first character that differs from `other`. */
export function firstDifference(text, other) {
  const at = [...text].findIndex((character, index) => character !== other[index])
  return text.slice(Math.max(0, at - 60), at + 160).replaceAll('\n', ' ')
}
