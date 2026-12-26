import { shallowReactive } from 'vue'
import { createRows, type Row } from './rows'

export { createRows, ELEMENTS, type Row, ROWS } from './rows'

export interface PageState {
  open: boolean
  chosen: number
  rows: Row[]
  /** Scroll position of the virtual list. */
  top: number
}

export function createState(): PageState {
  return shallowReactive({ open: true, chosen: -1, rows: createRows(), top: 0 })
}
