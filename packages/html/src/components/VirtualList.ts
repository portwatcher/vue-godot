import {
  defineComponent,
  h,
  ref,
  type PropType,
  type VNode,
} from '@vue/runtime-core'
import { Callable } from 'godot'
import {
  applyFiniteNumberProp,
  applyScrollContainerStyleProps,
  toScrollMode,
  type ScrollViewScrollbarMode,
} from '../utils/scrollContainer.js'
import {
  normalizeHtmlStyle,
  resolveBorderWidths,
  resolveMargin,
  resolvePadding,
  toNumericPixels,
  type HtmlStyle,
} from '../utils/styleMapping.js'
import { MouseFilter } from '../utils/controlInput.js'
import { useScrollArea } from '../utils/scrollArea.js'
import { htmlStyleProp } from '../utils/styleProps.js'
import { useHtmlComponentStyleResolver } from '../utils/styleResolver.js'
import { createDefaultSlot } from '../utils/slots.js'
import {
  nonNegativeFinite,
  positiveFinite,
  resolveItemCount,
  resolveVirtualListRange,
  type VirtualListRange,
} from '../utils/virtualList.js'
import { Div } from './Div.js'

export type VirtualListKeyExtractor = (
  item: unknown,
  index: number,
) => string | number

export interface VirtualListItemSlotProps {
  item: unknown
  index: number
  key: string | number
  range: VirtualListRange
}

function readKeyField(item: unknown, keyField: string): string | number | null {
  if (typeof item !== 'object' || item === null) {
    return null
  }

  const value = (item as Record<string, unknown>)[keyField]
  return typeof value === 'string' || typeof value === 'number' ? value : null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

interface GodotSignalLike {
  connect(callable: Callable): unknown
  disconnect(callable: Callable): unknown
  is_connected?: (callable: Callable) => boolean
}

interface VerticalScrollbarSource {
  get_v_scroll_bar: () => unknown
}

function hasScrollVertical(
  value: unknown,
): value is { scroll_vertical: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    finiteNumber((value as Record<string, unknown>).scroll_vertical) != null
  )
}

function hasVerticalScrollbarSource(
  value: unknown,
): value is VerticalScrollbarSource {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  return (
    typeof (value as Record<string, unknown>).get_v_scroll_bar === 'function'
  )
}

function isGodotSignal(value: unknown): value is GodotSignalLike {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.connect === 'function' &&
    typeof candidate.disconnect === 'function'
  )
}

function readVerticalScrollbarScrollingSignal(
  node: unknown,
): GodotSignalLike | null {
  if (!hasVerticalScrollbarSource(node)) {
    return null
  }

  const scrollbar = node.get_v_scroll_bar()
  if (typeof scrollbar !== 'object' || scrollbar === null) {
    return null
  }

  const signal = (scrollbar as Record<string, unknown>).scrolling
  return isGodotSignal(signal) ? signal : null
}

function isSignalConnected(
  signal: GodotSignalLike,
  callable: Callable,
): boolean {
  if (typeof signal.is_connected !== 'function') {
    return false
  }

  try {
    return signal.is_connected(callable)
  } catch {
    return false
  }
}

function resolveItemKey(
  item: unknown,
  index: number,
  keyField: string | undefined,
  keyExtractor: VirtualListKeyExtractor | undefined,
): string | number {
  const extracted = keyExtractor?.(item, index)
  if (typeof extracted === 'string' || typeof extracted === 'number') {
    return extracted
  }

  if (keyField) {
    const fieldValue = readKeyField(item, keyField)
    if (fieldValue != null) {
      return fieldValue
    }
  }

  return index
}

/** The place of the rows that are not there. A finger can land on it when the list moves fast, and it scrolls there too. */
function spacer(height: number, key: string) {
  return h('Control', {
    key,
    mouse_filter: MouseFilter.IGNORE,
    'custom_minimum_size:y': height,
  })
}

function resolveViewportHeight(
  height: number | undefined,
  style: HtmlStyle | undefined,
  itemHeight: number,
): number {
  const explicitHeight = positiveFinite(height, 0)
  if (explicitHeight > 0) {
    return explicitHeight
  }

  const styleHeight = toNumericPixels(style?.height)
  if (styleHeight != null && styleHeight > 0) {
    return styleHeight
  }

  return itemHeight * 10
}

/**
 * The style of one row. The spacers count `itemHeight` for each row, so the
 * padding, border and margin of `itemStyle` are part of that height.
 */
function resolveRowStyle(
  itemStyle: HtmlStyle | undefined,
  itemHeight: number,
): HtmlStyle {
  const style = itemStyle ?? {}
  const edges = [
    resolvePadding(style),
    resolveBorderWidths(style),
    resolveMargin(style),
  ]
  const outside = edges.reduce(
    (sum, edge) => sum + (edge ? edge.top + edge.bottom : 0),
    0,
  )

  return { ...style, height: Math.max(0, itemHeight - outside) }
}

/**
 * <VirtualList> — fixed-height vertical list virtualization.
 */
export const VirtualList = defineComponent({
  name: 'VirtualList',
  props: {
    items: {
      type: Array as PropType<readonly unknown[] | undefined>,
      default: undefined,
    },
    itemCount: {
      type: Number,
      default: undefined,
    },
    itemHeight: {
      type: Number,
      default: 32,
    },
    height: {
      type: Number,
      default: undefined,
    },
    overscan: {
      type: Number,
      default: 2,
    },
    scrollOffset: {
      type: Number,
      default: undefined,
    },
    keyField: {
      type: String,
      default: undefined,
    },
    keyExtractor: {
      type: Function as PropType<VirtualListKeyExtractor | undefined>,
      default: undefined,
    },
    scrollbarMode: {
      type: String as PropType<ScrollViewScrollbarMode>,
      default: 'auto',
    },
    scrollStep: {
      type: Number,
      default: undefined,
    },
    style: htmlStyleProp,
    contentStyle: htmlStyleProp,
    itemStyle: htmlStyleProp,
  },
  emits: ['scroll', 'scrollStarted', 'scrollEnded', 'update:scrollOffset'],
  setup(props, { attrs, emit, slots }) {
    const resolveStyle = useHtmlComponentStyleResolver('VirtualList', attrs)
    const touch = useScrollArea()
    let scrollNode: unknown = null
    let verticalScrollbarSignal: GodotSignalLike | null = null
    const internalScrollOffset = ref(0)
    let firstScrollOffset: number | null = null
    /** What the app asked for last, and where the node was then or has said to be since. */
    let askedScrollOffset: number | null = null
    let nodeScrollOffset = 0

    function syncScrollOffsetFromNode(): void {
      if (!hasScrollVertical(scrollNode)) {
        return
      }

      const nextScrollOffset = nonNegativeFinite(scrollNode.scroll_vertical)
      nodeScrollOffset = nextScrollOffset
      internalScrollOffset.value = nextScrollOffset
      emit('update:scrollOffset', nextScrollOffset)
      emit('scroll', nextScrollOffset)
    }

    /**
     * Goes where the app wants, but not to the place that this list has told
     * it: a `ScrollContainer` ends the scroll of a finger when its place is
     * set, also when it is there already.
     */
    function followScrollOffset(asked: number | null): void {
      if (asked === askedScrollOffset) {
        return
      }
      askedScrollOffset = asked
      if (
        asked != null &&
        asked !== nodeScrollOffset &&
        hasScrollVertical(scrollNode)
      ) {
        nodeScrollOffset = asked
        scrollNode.scroll_vertical = asked
      }
    }

    const scrollingCallable = new Callable(
      Callable.create(syncScrollOffsetFromNode),
    )

    function disconnectVerticalScrollbarSignal(): void {
      if (!verticalScrollbarSignal) {
        return
      }

      try {
        if (isSignalConnected(verticalScrollbarSignal, scrollingCallable)) {
          verticalScrollbarSignal.disconnect(scrollingCallable)
        }
      } catch {
        // The node may already be leaving the scene tree during unmount.
      } finally {
        verticalScrollbarSignal = null
      }
    }

    function attachScrollNode(node: unknown): void {
      if (scrollNode === node) {
        return
      }

      disconnectVerticalScrollbarSignal()
      scrollNode = node

      const nextSignal = readVerticalScrollbarScrollingSignal(node)
      if (!nextSignal) {
        return
      }

      try {
        if (!isSignalConnected(nextSignal, scrollingCallable)) {
          nextSignal.connect(scrollingCallable)
        }
        verticalScrollbarSignal = nextSignal
      } catch (error) {
        console.warn(
          '[vue-godot/html] Unable to connect VirtualList vertical scrollbar scrolling signal:',
          error,
        )
      }
    }

    function clearScrollNode(): void {
      disconnectVerticalScrollbarSignal()
      scrollNode = null
    }

    return () => {
      const itemHeight = positiveFinite(props.itemHeight, 32)
      const style = resolveStyle(props.style).style
      const contentStyle = normalizeHtmlStyle(props.contentStyle)
      const rowStyle = resolveRowStyle(
        normalizeHtmlStyle(props.itemStyle),
        itemHeight,
      )
      const viewportHeight = resolveViewportHeight(
        props.height,
        style,
        itemHeight,
      )
      const itemCount = resolveItemCount(props.items, props.itemCount)
      const controlledScrollOffset = finiteNumber(props.scrollOffset)
      const scrollOffset =
        controlledScrollOffset != null
          ? nonNegativeFinite(controlledScrollOffset)
          : internalScrollOffset.value
      if (firstScrollOffset == null) {
        firstScrollOffset = scrollOffset
        askedScrollOffset = controlledScrollOffset
        nodeScrollOffset = scrollOffset
      }
      const range = resolveVirtualListRange({
        itemCount,
        itemHeight,
        viewportHeight,
        scrollOffset,
        overscan: props.overscan,
      })
      const nodeProps: Record<string, unknown> = {
        clip_contents: true,
        horizontal_scroll_mode: toScrollMode(false, 'disabled'),
        vertical_scroll_mode: toScrollMode(true, props.scrollbarMode),
        'custom_minimum_size:y': viewportHeight,
        onScrollStarted: () => {
          touch.stopPresses()
          emit('scrollStarted')
        },
        onScrollEnded: () => emit('scrollEnded'),
        onVnodeMounted: (vnode: VNode) => {
          attachScrollNode(vnode.el)
        },
        onVnodeUpdated: (vnode: VNode) => {
          attachScrollNode(vnode.el)
          followScrollOffset(controlledScrollOffset)
        },
        onVnodeUnmounted: () => {
          clearScrollNode()
        },
      }

      touch.applyTouchProps(nodeProps)
      applyScrollContainerStyleProps(nodeProps, style, 'VirtualList')
      applyFiniteNumberProp(nodeProps, 'scroll_vertical', firstScrollOffset)
      applyFiniteNumberProp(
        nodeProps,
        'scroll_vertical_custom_step',
        props.scrollStep,
      )

      const children: VNode[] = []
      if (range.offsetTop > 0) {
        children.push(spacer(range.offsetTop, 'top-spacer'))
      }

      for (let index = range.startIndex; index < range.endIndex; index += 1) {
        const item = props.items?.[index]
        const key = resolveItemKey(
          item,
          index,
          props.keyField,
          props.keyExtractor,
        )
        const slotProps: VirtualListItemSlotProps = {
          item,
          index,
          key,
          range,
        }
        const rowChildren = slots.default?.(slotProps) ?? []
        children.push(
          h(
            Div,
            {
              key,
              style: rowStyle,
            },
            createDefaultSlot(() => rowChildren),
          ),
        )
      }

      if (range.offsetBottom > 0) {
        children.push(spacer(range.offsetBottom, 'bottom-spacer'))
      }

      return h('ScrollContainer', nodeProps, [
        h(
          Div,
          {
            style: {
              ...(contentStyle ?? {}),
              flexDirection: 'column',
              // A gap would move every row away from its computed offset.
              gap: 0,
            },
          },
          createDefaultSlot(() => children),
        ),
      ])
    }
  },
})
