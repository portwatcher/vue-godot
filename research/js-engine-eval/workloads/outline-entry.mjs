// Entry of the outline bundle: hit-region sources of @vue-godot/desktop,
// copied from the pinned ref by scripts/build-bundles.mjs.
import {
  createShapeContext,
  shapeOutline,
} from '../build/desktop/hit-region/shapes.ts'
import { polygonsHash } from '../build/desktop/hit-region/polygon.ts'

globalThis.__outline = { createShapeContext, shapeOutline, polygonsHash }
