import { type App, type Component, createVaporApp, vaporInteropPlugin } from 'vue'

/** Vapor components, and VDOM components among them. */
export const createPage = (page: Component, props: Record<string, unknown>): App => createVaporApp(page, props).use(vaporInteropPlugin)
