/**
 * Marks a `.js` bundle as CommonJS for godot-js-runtime. Builds write this
 * spelling.
 */
export const commonJsBundleBanner =
  '/*! godot-js-runtime:format=commonjs */' as const

/**
 * The banner spelling from before the rename of GodotJS to godot-js-runtime.
 * godot-js-runtime accepts it for good, so older bundles keep working.
 */
export const legacyCommonJsBundleBanner =
  '/*! godotjs:format=commonjs */' as const

const byteOrderMark = '\uFEFF'
// The ASCII whitespace that godot-js-runtime skips (C isspace).
const leadingWhitespace = /^[ \t\n\v\f\r]+/
const strictDirectives = ['"use strict";', "'use strict';"] as const
const inlineSourceMapPattern =
  /(\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,)([A-Za-z0-9+/=]+)/

/**
 * True when godot-js-runtime reads `code` as CommonJS: after an optional byte order
 * mark, whitespace and `"use strict";`, the code starts with
 * {@link commonJsBundleBanner} or {@link legacyCommonJsBundleBanner}. Same rule
 * as the godot-js-runtime module loader.
 */
export function hasCommonJsBundleBanner(code: string): boolean {
  let rest = (code.startsWith(byteOrderMark) ? code.slice(1) : code).replace(
    leadingWhitespace,
    '',
  )
  const directive = strictDirectives.find((value) => rest.startsWith(value))
  if (directive) {
    rest = rest.slice(directive.length).replace(leadingWhitespace, '')
  }
  return (
    rest.startsWith(commonJsBundleBanner) ||
    rest.startsWith(legacyCommonJsBundleBanner)
  )
}

/**
 * Puts {@link commonJsBundleBanner} on a line of its own at the start of
 * `code` (after a byte order mark) unless it is already there. A
 * `"use strict"` directive after the comment stays a directive.
 */
export function withCommonJsBundleBanner(code: string): string {
  if (hasCommonJsBundleBanner(code)) return code
  const prefix = code.startsWith(byteOrderMark) ? byteOrderMark : ''
  return `${prefix}${commonJsBundleBanner}\n${code.slice(prefix.length)}`
}

// Structural subsets of the Rollup/Rolldown types that Vite plugins use, so
// this package needs no build-tool dependency.
interface SourceMapLike {
  mappings: string
}

interface OutputChunkLike {
  type: 'chunk'
  fileName: string
  code: string
  map?: SourceMapLike | null
}

interface OutputAssetLike {
  type: 'asset'
  fileName: string
  source: string | Uint8Array
}

type OutputBundleLike = Record<string, OutputChunkLike | OutputAssetLike>

function bundleOutputs(
  bundle: OutputBundleLike,
): Array<OutputChunkLike | OutputAssetLike> {
  return Object.keys(bundle).map((fileName) => bundle[fileName])
}

interface OutputOptionsLike {
  format?: string
}

interface PluginContextLike {
  error(message: string): never
}

/** The Vite/Rollup plugin returned by {@link commonJsBundleFormat}. */
export interface CommonJsBundleFormatPlugin {
  name: string
  enforce: 'post'
  generateBundle: {
    order: 'post'
    handler(options: OutputOptionsLike, bundle: OutputBundleLike): void
  }
  writeBundle(
    this: PluginContextLike,
    options: OutputOptionsLike,
    bundle: OutputBundleLike,
  ): void
}

function isCommonJsOutput(options: OutputOptionsLike): boolean {
  return options.format === 'cjs' || options.format === 'commonjs'
}

// One generated line was added in front of the code.
function shiftMappings(mappings: string): string {
  return `;${mappings}`
}

function shiftSourceMapAsset(asset: OutputAssetLike | undefined): void {
  if (!asset || asset.type !== 'asset' || typeof asset.source !== 'string') {
    return
  }
  const map = JSON.parse(asset.source) as SourceMapLike
  map.mappings = shiftMappings(map.mappings)
  asset.source = JSON.stringify(map)
}

function shiftInlineSourceMap(code: string): string {
  return code.replace(inlineSourceMapPattern, (_match, prefix, data) => {
    const map = JSON.parse(
      Buffer.from(String(data), 'base64').toString('utf-8'),
    ) as SourceMapLike
    map.mappings = shiftMappings(map.mappings)
    return `${String(prefix)}${Buffer.from(JSON.stringify(map)).toString('base64')}`
  })
}

/**
 * Vite (and Rollup/Rolldown) plugin for godot-js-runtime CommonJS bundles: every
 * `cjs` output chunk starts with {@link commonJsBundleBanner}, so godot-js-runtime
 * reads the `.js` files as CommonJS.
 *
 * `build.rollupOptions.output.banner` alone is not enough: Vite 7 library
 * builds remove `/*!` comments (its default `esbuild.legalComments` is
 * `'none'`), and godot-js-runtime then evaluates the bundle as an ES module
 * ("ReferenceError: exports is not defined"). The plugin adds the banner
 * after all other output transforms and keeps source maps aligned. If a
 * later plugin still removes it, the build fails with an explanation.
 */
export function commonJsBundleFormat(): CommonJsBundleFormatPlugin {
  return {
    name: 'vue-godot:commonjs-bundle-format',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(options, bundle) {
        if (!isCommonJsOutput(options)) return
        for (const output of bundleOutputs(bundle)) {
          if (output.type !== 'chunk' || hasCommonJsBundleBanner(output.code)) {
            continue
          }
          output.code = shiftInlineSourceMap(
            withCommonJsBundleBanner(output.code),
          )
          if (output.map)
            output.map.mappings = shiftMappings(output.map.mappings)
          const mapAsset = bundle[`${output.fileName}.map`]
          if (mapAsset?.type === 'asset') shiftSourceMapAsset(mapAsset)
        }
      },
    },
    writeBundle(options, bundle) {
      if (!isCommonJsOutput(options)) return
      const unmarked = bundleOutputs(bundle)
        .filter(
          (output): output is OutputChunkLike =>
            output.type === 'chunk' && !hasCommonJsBundleBanner(output.code),
        )
        .map((output) => output.fileName)
      if (unmarked.length > 0) {
        this.error(
          `godot-js-runtime would read ${unmarked.join(', ')} as ES modules and fail with "exports is not defined": ` +
            `the CommonJS output does not start with ${commonJsBundleBanner}. ` +
            'A Vite plugin that runs after vue-godot:commonjs-bundle-format removed it.',
        )
      }
    },
  }
}
