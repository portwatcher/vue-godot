import { readKeyboardHeight } from '@vue-godot/device/insets'
import { zeroEdgeInsets, type EdgeInsets } from './edgeInsets.js'
import {
  normalizeHtmlStyle,
  resolvePadding,
  toNumericPixels,
  type HtmlStyleInput,
} from './styleMapping.js'

export type KeyboardAvoidingBehavior = 'padding' | 'position' | 'height'

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonNegative(value: number): number {
  return Math.max(0, value)
}

/** In the units of Control nodes. `fallbackHeight` is for a display server that gives no height. */
export function readVirtualKeyboardHeight(
  fallbackHeight?: number,
): number {
  return (
    readKeyboardHeight() ?? nonNegative(finiteNumber(fallbackHeight) ?? 0)
  )
}

export function normalizeKeyboardAvoidingBehavior(
  value: string | undefined,
): KeyboardAvoidingBehavior {
  switch (value) {
    case 'height':
    case 'position':
    case 'padding':
      return value
    case undefined:
      return 'padding'
    default:
      return 'padding'
  }
}

export function resolveKeyboardAvoidanceHeight(
  keyboardHeight: number,
  keyboardVerticalOffset: number | undefined,
  enabled: boolean,
): number {
  if (!enabled) {
    return 0
  }

  return nonNegative(
    keyboardHeight - (finiteNumber(keyboardVerticalOffset) ?? 0),
  )
}

export function resolveKeyboardAvoidingInsets(
  style: HtmlStyleInput,
  keyboardAvoidance: number,
  includeKeyboardAvoidance: boolean,
): EdgeInsets {
  const stylePadding =
    resolvePadding(normalizeHtmlStyle(style) ?? {}) ?? zeroEdgeInsets

  return {
    top: stylePadding.top,
    right: stylePadding.right,
    bottom:
      stylePadding.bottom +
      (includeKeyboardAvoidance ? keyboardAvoidance : 0),
    left: stylePadding.left,
  }
}

export function resolveKeyboardAvoidingHeight(
  style: HtmlStyleInput,
  keyboardAvoidance: number,
): number | null {
  const height = toNumericPixels(normalizeHtmlStyle(style)?.height)
  return height == null ? null : nonNegative(height - keyboardAvoidance)
}
