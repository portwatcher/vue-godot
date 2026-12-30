import { readSafeArea } from '@vue-godot/device/insets'
import { zeroEdgeInsets } from './edgeInsets.js'
import {
  normalizeHtmlStyle,
  resolvePadding,
  type HtmlStyleInput,
} from './styleMapping.js'

export type SafeAreaEdge = 'top' | 'right' | 'bottom' | 'left'

export interface SafeAreaInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export const allSafeAreaEdges: SafeAreaEdge[] = [
  'top',
  'right',
  'bottom',
  'left',
]

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonNegative(value: number): number {
  return Math.max(0, value)
}

export function normalizeSafeAreaInsets(
  value: Partial<SafeAreaInsets> | undefined,
): SafeAreaInsets {
  return {
    top: nonNegative(finiteNumber(value?.top) ?? 0),
    right: nonNegative(finiteNumber(value?.right) ?? 0),
    bottom: nonNegative(finiteNumber(value?.bottom) ?? 0),
    left: nonNegative(finiteNumber(value?.left) ?? 0),
  }
}

/** In the units of Control nodes. `fallbackInsets` is for a display server without a safe area. */
export function readSafeAreaInsets(
  fallbackInsets?: Partial<SafeAreaInsets>,
): SafeAreaInsets {
  return readSafeArea() ?? normalizeSafeAreaInsets(fallbackInsets)
}

export function resolveSafeAreaPadding(
  style: HtmlStyleInput,
  safeAreaInsets: SafeAreaInsets,
  edges: SafeAreaEdge[] | undefined,
): SafeAreaInsets {
  const activeEdges = new Set(edges ?? allSafeAreaEdges)
  const stylePadding =
    resolvePadding(normalizeHtmlStyle(style) ?? {}) ?? zeroEdgeInsets

  return {
    top: stylePadding.top + (activeEdges.has('top') ? safeAreaInsets.top : 0),
    right:
      stylePadding.right +
      (activeEdges.has('right') ? safeAreaInsets.right : 0),
    bottom:
      stylePadding.bottom +
      (activeEdges.has('bottom') ? safeAreaInsets.bottom : 0),
    left:
      stylePadding.left + (activeEdges.has('left') ? safeAreaInsets.left : 0),
  }
}
