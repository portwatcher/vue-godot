import { type App, type Component, createApp, vaporInteropPlugin } from 'vue'

/** VDOM components, and Vapor components among them. */
export const createPage = (page: Component, props: Record<string, unknown>): App => createApp(page, props).use(vaporInteropPlugin)
