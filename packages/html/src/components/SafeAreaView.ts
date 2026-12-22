import { defineComponent, h } from '@vue/runtime-core'
import {
  createBackgroundPanelStyle,
  createBackgroundTexturePanelProps,
  createBackgroundTexturePanelStyle,
} from '../utils/backgroundStyle.js'
import { useBackgroundTexture } from '../utils/backgroundTexture.js'
import { applyCommonControlStyleProps } from '../utils/controlStyle.js'
import { createMarginThemeOverrides } from '../utils/edgeInsets.js'
import { uncoveredSafeArea, useNativeInsets } from '../utils/nativeInsets.js'
import {
  allSafeAreaEdges,
  readDisplayServerSafeAreaInsets,
  resolveSafeAreaPadding,
  type SafeAreaEdge,
  type SafeAreaInsets,
} from '../utils/safeArea.js'
import { normalizeHtmlStyle } from '../utils/styleMapping.js'
import { htmlStyleProp } from '../utils/styleProps.js'
import { useHtmlComponentStyleResolver } from '../utils/styleResolver.js'
import { asDefaultSlot } from '../utils/slots.js'
import { Div } from './Div.js'

/**
 * <SafeAreaView> — pads content away from display cutouts and unsafe edges.
 */
export const SafeAreaView = defineComponent({
  name: 'SafeAreaView',
  props: {
    edges: {
      type: Array as () => SafeAreaEdge[],
      default: () => [...allSafeAreaEdges],
    },
    fallbackInsets: {
      type: Object as () => Partial<SafeAreaInsets>,
      default: undefined,
    },
    style: htmlStyleProp,
    contentStyle: htmlStyleProp,
  },
  setup(props, { attrs, slots }) {
    const resolveStyle = useHtmlComponentStyleResolver('SafeAreaView', attrs)
    const backgroundTexture = useBackgroundTexture(
      () => resolveStyle(props.style).style,
      'SafeAreaView',
    )

    const nativeInsets = useNativeInsets()

    return () => {
      const style = resolveStyle(props.style).style
      const contentStyle = normalizeHtmlStyle(props.contentStyle)
      const native = nativeInsets()
      const safeAreaInsets = native
        ? uncoveredSafeArea(native)
        : readDisplayServerSafeAreaInsets(props.fallbackInsets)
      const padding = resolveSafeAreaPadding(
        style,
        safeAreaInsets,
        props.edges,
      )
      const nodeProps: Record<string, unknown> = {}
      applyCommonControlStyleProps(nodeProps, style, 'SafeAreaView')

      const content = h(
        Div,
        { style: contentStyle ?? {} },
        asDefaultSlot(slots.default),
      )
      const marginProps = createMarginThemeOverrides(padding)
      const backgroundTextureStyle = createBackgroundTexturePanelStyle(
        backgroundTexture.value,
      )
      const backgroundStyle = createBackgroundPanelStyle(style)
      let paddedContent = h('MarginContainer', marginProps, [content])

      if (backgroundStyle && backgroundTextureStyle) {
        paddedContent = h(
          'PanelContainer',
          createBackgroundTexturePanelProps(backgroundTextureStyle),
          [paddedContent],
        )
      }

      if (!backgroundStyle && !backgroundTextureStyle) {
        return h('MarginContainer', { ...nodeProps, ...marginProps }, [content])
      }

      const panelProps: Record<string, unknown> = { ...nodeProps }
      panelProps['theme_override_styles/panel'] =
        backgroundStyle ?? backgroundTextureStyle

      return h('PanelContainer', panelProps, [paddedContent])
    }
  },
})
