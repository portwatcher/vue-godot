// Pages on screens in a room, for the suites next to this file. `scripts/screens.mjs` gives the CSS and the font.
import { FileAccess, OS, type Vector2, Vector3 } from 'godot'
import type { App, h } from 'vue'
import { assert, frames, Room } from '../../../browser/test/runtime/screen-3d-world'
import { PageScreen3D, type PageScreen3DOptions } from '../../src/godot/page-screen-3d'
import { Document, type HTMLElement } from '../../src/index'
import { createWindowApp } from '../../src/vue'

interface Job {
  font: { family: string; file: string }
  ua: string
  table: string
}
const job = JSON.parse(OS.get_environment('PAGE_JOB')) as Job
const bytes = (file: string): Uint8Array => new Uint8Array(FileAccess.get_file_as_bytes(file).to_array_buffer())
export const prepare: PageScreen3DOptions['prepare'] = (host) => {
  host.addFont(job.font.family, bytes(job.font.file))
  host.loadTable(bytes(job.ua), 'user-agent')
  host.loadTable(bytes(job.table))
}

export type Render = () => ReturnType<typeof h>

/** Options for a page without a background. */
export function clear(): Partial<PageScreen3DOptions> {
  const document = new Document()
  document.body.className = 'clear'
  return { document, transparent: true }
}

export async function until(done: () => boolean, what: string): Promise<void> {
  for (let frame = 0; frame < 2000; frame++) {
    if (done()) return
    await frames(1)
  }
  throw new Error(`${what} did not come`)
}

/** A room with pages. */
export class PageRoom extends Room {
  private readonly pages: { page: PageScreen3D; app: App<unknown> | null }[] = []

  /** A page of 800 x 400 pixels that fills most of the view. */
  async show(render: Render | null, options: Partial<PageScreen3DOptions> = {}, x = 0): Promise<PageScreen3D> {
    const page = new PageScreen3D({ prepare, resolution: [800, 400], width: 2, ...options })
    page.node.position = new Vector3(x, 0, 0)
    this.node.add_child(page.node)
    const app = render && createWindowApp(page.document, { render })
    app?.mount(page.document.body)
    this.pages.push({ page, app })
    await frames(3)
    return page
  }
  override async close(): Promise<void> {
    for (const { page, app } of this.pages) {
      app?.unmount()
      page.dispose()
    }
    await super.close()
  }

  /** A place in an element, from its top left corner. The middle without one. */
  over(page: PageScreen3D, element: HTMLElement, at?: [number, number]): Vector2 {
    const { x, y, width, height } = element.getBoundingClientRect()
    assert(width > 0, `<${element.localName}> has no box`)
    return this.spot(page.screen, x + (at?.[0] ?? width / 2), y + (at?.[1] ?? height / 2))
  }
  async press(page: PageScreen3D, selector: string, button?: number): Promise<void> {
    this.click(this.over(page, find(page, selector)), button)
    await frames(2)
  }
  async write(text: string): Promise<void> {
    for (const letter of text) this.type(letter.toUpperCase().charCodeAt(0))
    await frames(2)
  }
}

export function find<Item extends HTMLElement = HTMLElement>(page: PageScreen3D, selector: string): Item {
  const element = page.document.querySelector(selector)
  assert(element, `the page has no ${selector}`)
  return element as Item
}
