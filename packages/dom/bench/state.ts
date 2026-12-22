export interface Row {
  id: number
  title: string
  text: string
  minutes: number
}
export interface PageState {
  open: boolean
  chosen: number
  rows: Row[]
}

/** 143 rows of 7 elements, the list of the benchmark in `packages/css`. */
export const ROWS = 143
export const ELEMENTS = ROWS * 7 + 1

export function createRows(): Row[] {
  return Array.from({ length: ROWS }, (_, id) => ({
    id,
    title: `Conversation number ${id + 1}`,
    text: 'The latest message of this entry, long enough to be cut',
    minutes: id % 60,
  }))
}
