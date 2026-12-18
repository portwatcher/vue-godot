import {
  defineComponent,
  h,
  ref,
  shallowRef,
  watch,
  type PropType,
} from '@vue/runtime-core'
import { AtlasTexture, Rect2, type Control, type Texture2D } from 'godot'
import {
  applyControlSizeProps,
  applyTransformStyleProps,
  applyMotionStyleProps,
} from '../utils/controlStyle.js'
import {
  describeImageSourceForLog,
  redactUrlQueries,
} from '../utils/imageSourceLog.js'
import { coverRegion, parseObjectPosition } from '../utils/objectPosition.js'
import { warnUnsupportedStyleProps } from '../utils/styleMapping.js'
import { htmlStyleProp } from '../utils/styleProps.js'
import { useHtmlComponentStyleResolver } from '../utils/styleResolver.js'
import {
  applyPositionedCoverProps,
  applyTextureRectObjectFitProps,
} from '../utils/textureRectFit.js'
import {
  classifySource,
  loadTexture,
  type RemoteTextureFit,
} from '../utils/textureLoader.js'

/** Payload of `<Img>`'s `error` event. */
export interface HtmlImageErrorEvent {
  /** The `src` that failed, as given (it may contain a signed query). */
  src: string
  /** The thrown error, or `null` when the source gave no usable image (HTTP error, unknown format, decode error, missing file). */
  error: unknown
}

/**
 * <Img> — image display component.
 *
 * Maps to a Godot TextureRect node. Resolves web-style `src` paths
 * to Godot resource paths and loads the texture automatically.
 *
 * Supported source types:
 *   - Godot resource paths: `res://icon.svg`, `user://saves/pic.png`
 *   - Relative / absolute paths: `./assets/logo.png`, `/textures/bg.png`
 *   - Data URIs: `data:image/png;base64,iVBOR…`
 *   - Remote URLs: `https://example.com/image.png`
 *
 * Style support:
 *   - `width` / `height` → `custom_minimum_size`
 *   - `objectFit`        → `expand_mode` + `stretch_mode`
 *   - `objectPosition`   → which part a `cover` crop keeps (`center top`)
 *
 * Events:
 *   - `error` ({ src, error }) when a source gives no image; a console warning
 *     names the source without the query of a URL.
 *
 * Usage:
 *   <Img src="./assets/logo.png"></Img>
 *   <Img src="res://icon.svg" :style="{ width: 64, height: 64, objectFit: 'contain' }"></Img>
 *   <Img src="data:image/png;base64,iVBOR..."></Img>
 *   <Img src="https://example.com/photo.jpg"></Img>
 *   <Img :src="signedUrl" :cache-key="'portrait:' + id"></Img>
 *   <Img :src="portrait" :style="{ objectFit: 'cover', objectPosition: 'center top' }" @error="onMissing"></Img>
 *
 * Remote images go through the in-memory remote texture cache: components
 * that show one URL share one request and one texture. `cacheKey` replaces
 * the URL as the cache key (signed URLs whose query changes).
 */
export const Img = defineComponent({
  name: 'Img',
  props: {
    src: {
      type: String,
      default: undefined,
    },
    /** Remote images: cache key instead of the URL (signed URLs). */
    cacheKey: {
      type: String,
      default: undefined,
    },
    /** Remote images: maximum decoded texture width in pixels. */
    maxWidth: {
      type: Number,
      default: undefined,
    },
    /** Remote images: maximum decoded texture height in pixels. */
    maxHeight: {
      type: Number,
      default: undefined,
    },
    /**
     * Remote images: fit mode for `maxWidth`/`maxHeight` decoding
     * (`'contain'` preserves aspect ratio; `'cover'` crops to the target aspect
     * ratio before resizing using `cropPosition` or `style.objectPosition`).
     */
    decodeFit: {
      type: String as PropType<RemoteTextureFit>,
      default: 'contain',
    },
    /** Remote images: CSS `object-position` anchor for `decodeFit="cover"`. */
    cropPosition: {
      type: String,
      default: undefined,
    },
    /** Remote images: generate mipmaps on the decoded texture. */
    mipmaps: {
      type: Boolean,
      default: false,
    },
    style: htmlStyleProp,
  },
  emits: {
    error: (event: HtmlImageErrorEvent) => typeof event?.src === 'string',
  },
  setup(props, context) {
    const resolveStyle = useHtmlComponentStyleResolver('Img', context?.attrs)
    const texture = shallowRef<Texture2D | null>(null)
    const loading = ref(false)
    // Laid-out size of the node, for a positioned cover without an explicit size.
    const measured = shallowRef<{ width: number; height: number } | null>(null)
    let node: Control | null = null
    let atlas: AtlasTexture | null = null

    function reportFailure(src: string, error: unknown): void {
      const reason =
        error instanceof Error ? `: ${redactUrlQueries(error.message)}` : ''
      console.warn(
        `[vue-godot/html] <Img> could not load ${describeImageSourceForLog(src)}${reason}`,
      )
      context?.emit?.('error', { src, error: error ?? null })
    }

    // String `src` prop — handles local, data-URI, and remote sources.
    // A load that finishes after `src` changed again is dropped.
    let loadVersion = 0
    watch(
      () =>
        [
          props.src,
          props.cacheKey,
          props.maxWidth,
          props.maxHeight,
          props.decodeFit,
          props.decodeFit === 'cover'
            ? (props.cropPosition || resolveStyle(props.style).style?.objectPosition)
            : undefined,
          props.mipmaps,
        ] as const,
      async ([
        src,
        cacheKey,
        maxWidth,
        maxHeight,
        decodeFit,
        cropPosition,
        mipmaps,
      ]) => {
        const version = ++loadVersion
        if (!src) {
          texture.value = null
          return
        }

        const remote = classifySource(src) === 'remote'
        // Remote: async; show nothing (or the stale texture) while loading.
        if (remote) loading.value = true
        let loaded: Texture2D | null = null
        let failure: unknown = null
        try {
          loaded = await loadTexture(
            src,
            remote
              ? {
                  cacheKey,
                  maxWidth,
                  maxHeight,
                  fit: decodeFit,
                  cropPosition,
                  mipmaps,
                }
              : {},
          )
        } catch (error) {
          failure = error
        } finally {
          if (remote && version === loadVersion) loading.value = false
        }
        if (version !== loadVersion) return
        texture.value = loaded
        if (!loaded) reportFailure(src, failure)
      },
      { immediate: true },
    )

    /** The visible region of a cover crop placed by `objectPosition`, or `null` for Godot's centred cover. */
    function positionedCover(
      source: Texture2D,
      objectPosition: string | undefined,
      box: { width: number; height: number } | null,
    ): Texture2D | null {
      const position = objectPosition ? parseObjectPosition(objectPosition) : null
      if (!position || (position.x === 0.5 && position.y === 0.5) || !box) {
        return null
      }
      const texW = Number(source.get_width())
      const texH = Number(source.get_height())
      const region = coverRegion({ width: texW, height: texH }, box, position)
      if (!region) return null
      // Skip AtlasTexture when the source already matches the target box aspect (e.g. decodeFit="cover").
      if (
        region.x <= 0.5 &&
        region.y <= 0.5 &&
        texW - region.width <= 1 &&
        texH - region.height <= 1
      ) {
        return null
      }
      atlas ??= new AtlasTexture()
      if (atlas.atlas !== source) atlas.atlas = source
      atlas.region = new Rect2(region.x, region.y, region.width, region.height)
      return atlas
    }

    function measure(): void {
      const size = node?.size
      if (size) measured.value = { width: size.x, height: size.y }
    }

    return () => {
      const style = resolveStyle(props.style).style
      warnUnsupportedStyleProps(style, 'Img')
      const nodeProps: Record<string, unknown> = {}

      const resolvedSize = applyControlSizeProps(nodeProps, style)
      const hasExplicitSize =
        resolvedSize.widthPixels != null ||
        resolvedSize.heightPixels != null ||
        resolvedSize.widthRatio != null ||
        resolvedSize.heightRatio != null

      applyTextureRectObjectFitProps(nodeProps, style, hasExplicitSize)

      if (texture.value) {
        let shown: Texture2D | null = null
        if (style?.objectFit === 'cover' && style.objectPosition) {
          // The box: both sizes in pixels from the style, else the laid-out size.
          const explicitBox =
            resolvedSize.widthPixels != null && resolvedSize.heightPixels != null
              ? {
                  width: resolvedSize.widthPixels,
                  height: resolvedSize.heightPixels,
                }
              : null
          shown = positionedCover(
            texture.value,
            style.objectPosition,
            explicitBox ?? measured.value,
          )
          if (!explicitBox) {
            nodeProps['ref'] = (element: unknown) => {
              node = (element as Control | null) ?? null
            }
            nodeProps['onResized'] = measure
          }
        }
        if (shown) applyPositionedCoverProps(nodeProps)
        nodeProps['texture'] = shown ?? texture.value
      }

      if (props.mipmaps === true) {
        // CanvasItem.TextureFilter.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS = 4.
        nodeProps['texture_filter'] = 4
      }

      // Flip — not supported; use CSS transform: scaleX(-1)/scaleY(-1)
      // in a future style update if needed.

      // display: none
      if (style?.display === 'none') {
        nodeProps['visible'] = false
      }
      applyTransformStyleProps(nodeProps, style)
      applyMotionStyleProps(nodeProps, style)

      return h('TextureRect', nodeProps)
    }
  },
})
