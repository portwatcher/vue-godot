import { defineHostConfig } from '@pocketjs/framework/host-config'

export default defineHostConfig({
  hosts: ['macos-widget'],
  app: {
    id: 'org.vuegodot.rival.pocketjs',
    title: 'rival',
    version: '1.0.0',
    entry: 'main.ts',
    output: 'rival-main',
    framework: 'vue-vapor',
    viewport: { dynamic: { default: [412, 915], min: [240, 180] } },
    features: [
      'text.glyphs.baked',
      'input.buttons',
      'input.pointer',
      'display.viewport.live',
    ],
    // The built-in sizes have no 11. Inter comes with PocketJS, but only regular and bold.
    fonts: { slots: [{ slot: 24, px: 11, face: 'bold' }] },
  },
})
