import { createFontStyleOverride } from './fontLoader.js'
import { createBackgroundPanelStyle } from './backgroundStyle.js'
import { createOpacityModulate, parseGodotColor } from './godotColor.js'
import { scaleHtmlFontSize } from './fontScale.js'
import {
  applyStyleSizeProps,
  normalizeHtmlStyle,
  warnUnsupportedStyleProps,
  type HtmlStyleInput,
  type ResolvedStyleSize,
} from './styleMapping.js'
import type { HtmlComponentStateName } from './styleResolver.js'
import { resolveTransformStyle } from './transformStyle.js'
import { applyMotionStyleProps } from './styleTransition.js'

export type GodotPropBag = Record<string, unknown>

export function applyControlSizeProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
): ResolvedStyleSize {
  return applyStyleSizeProps(nodeProps, normalizeHtmlStyle(style))
}

function applyFontColorProp(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
  colorName: string,
): void {
  const color = normalizeHtmlStyle(style)?.color
  const parsed = typeof color === 'string' ? parseGodotColor(color) : null
  if (parsed) {
    nodeProps[`theme_override_colors/${colorName}`] = parsed
  }
}

export function applyFontStyleProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
): void {
  const normalizedStyle = normalizeHtmlStyle(style)
  if (
    typeof normalizedStyle?.fontSize === 'number' &&
    Number.isFinite(normalizedStyle.fontSize)
  ) {
    nodeProps['theme_override_font_sizes/font_size'] = scaleHtmlFontSize(
      normalizedStyle.fontSize,
    )
  }

  const fontOverride = createFontStyleOverride(
    normalizedStyle?.fontFamily,
    normalizedStyle?.fontWeight,
  )
  if (fontOverride) {
    nodeProps['theme_override_fonts/font'] = fontOverride
  }

  applyFontColorProp(nodeProps, normalizedStyle, 'font_color')
}

export function applyDisplayAndOpacityProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
): void {
  const normalizedStyle = normalizeHtmlStyle(style)
  if (normalizedStyle?.display === 'none') {
    nodeProps['visible'] = false
  }

  if (
    typeof normalizedStyle?.opacity === 'number' &&
    Number.isFinite(normalizedStyle.opacity)
  ) {
    nodeProps['modulate'] = createOpacityModulate(normalizedStyle.opacity)
  }
}

function addNumericProp(
  nodeProps: GodotPropBag,
  key: string,
  amount: number,
): void {
  const current = nodeProps[key]
  nodeProps[key] = (typeof current === 'number' ? current : 0) + amount
}

export function applyTransformStyleProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
): void {
  const normalizedStyle = normalizeHtmlStyle(style)
  const transform = resolveTransformStyle(normalizedStyle?.transform)
  if (!transform) {
    return
  }

  if (transform.translateX !== 0) {
    addNumericProp(nodeProps, 'position:x', transform.translateX)
  }
  if (transform.translateY !== 0) {
    addNumericProp(nodeProps, 'position:y', transform.translateY)
  }
  if (transform.scaleX !== 1) {
    nodeProps['scale:x'] = transform.scaleX
  }
  if (transform.scaleY !== 1) {
    nodeProps['scale:y'] = transform.scaleY
  }
  if (transform.rotation !== 0) {
    nodeProps.rotation = transform.rotation
  }
}

export function applyCommonControlStyleProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
  componentName = 'Control',
): void {
  const normalizedStyle = normalizeHtmlStyle(style)
  warnUnsupportedStyleProps(normalizedStyle, componentName)
  applyControlSizeProps(nodeProps, normalizedStyle)
  applyFontStyleProps(nodeProps, normalizedStyle)
  applyDisplayAndOpacityProps(nodeProps, normalizedStyle)
  applyTransformStyleProps(nodeProps, normalizedStyle)
  applyMotionStyleProps(nodeProps, normalizedStyle)
}

export function applyControlStyleBoxProps(
  nodeProps: GodotPropBag,
  style: HtmlStyleInput,
  styleName = 'normal',
): void {
  const styleBox = createBackgroundPanelStyle(normalizeHtmlStyle(style))
  if (styleBox) {
    nodeProps[`theme_override_styles/${styleName}`] = styleBox
  }
}

export function applyControlStateStyleBoxProps(
  nodeProps: GodotPropBag,
  stateStyles: Partial<
    Record<
      | 'hover'
      | 'pressed'
      | 'focus'
      | 'focusVisible'
      | 'disabled'
      | 'checked'
      | 'readOnly'
      | 'selected',
      HtmlStyleInput
    >
  >,
  names: Partial<
    Record<
      | 'hover'
      | 'pressed'
      | 'focus'
      | 'focusVisible'
      | 'disabled'
      | 'checked'
      | 'readOnly'
      | 'selected',
      string
    >
  > = {
    hover: 'hover',
    pressed: 'pressed',
    focus: 'focus',
    focusVisible: 'focus',
    disabled: 'disabled',
    checked: 'pressed',
    readOnly: 'read_only',
    selected: 'pressed',
  },
): void {
  for (const [stateName, styleName] of Object.entries(names)) {
    if (!styleName) {
      continue
    }
    applyControlStyleBoxProps(
      nodeProps,
      stateStyles[stateName as keyof typeof stateStyles],
      styleName,
    )
  }
}

/** `color` in the rules of a state: a button of Godot draws its text in another color of the theme in each one. */
export function applyControlStateFontColorProps(
  nodeProps: GodotPropBag,
  stateStyles: Partial<Record<HtmlComponentStateName, HtmlStyleInput>>,
): void {
  const names: Partial<Record<HtmlComponentStateName, string>> = {
    hover: 'font_hover_color',
    pressed: 'font_pressed_color',
    focus: 'font_focus_color',
    focusVisible: 'font_focus_color',
    disabled: 'font_disabled_color',
  }
  for (const [stateName, colorName] of Object.entries(names)) {
    applyFontColorProp(
      nodeProps,
      stateStyles[stateName as HtmlComponentStateName],
      colorName,
    )
  }
}

export {
  applyAnimationStyleProps,
  applyMotionStyleProps,
  applyTransitionStyleProps,
  registerStyleKeyframes,
  unregisterStyleKeyframes,
} from './styleTransition.js'
export type { StyleKeyframe, StyleKeyframeStyle } from './styleTransition.js'
