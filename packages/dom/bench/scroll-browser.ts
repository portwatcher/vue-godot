// The page of `scroll.ts` in a browser, for a comparison on the same device: `?mode=all`, `?mode=cells` or `?mode=grid`.
import { type Component, createApp } from 'vue'
import Page from './scroll.vue'

const CARDS = 200
const mode = new URL(location.href).searchParams.get('mode') ?? 'all'

async function pictures(): Promise<string[]> {
  const canvas = document.createElement('canvas')
  ;[canvas.width, canvas.height] = [360, 480]
  const context = canvas.getContext('2d')!
  const out: string[] = []
  for (let index = 0; index < CARDS; index++) {
    for (let step = 0; step < 48; step++) {
      context.fillStyle = `hsl(${(index * 37 + step * 3) % 360} 60% ${30 + (step % 24)}%)`
      context.fillRect((step * 53) % 360, step * 10, 360, 10 + ((step * index) % 40))
    }
    out.push(URL.createObjectURL((await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', 0.8)))!))
  }
  return out
}

void pictures().then((addresses) => {
  const target = document.createElement('div')
  target.style.height = '100vh'
  document.body.append(target)
  const page = createApp(Page as Component, { mode, count: CARDS, picture: (index: number) => addresses[index] }).mount(target) as unknown as { list: HTMLElement; resize(height: number): void }
  page.resize(innerHeight)
  document.title = `ready ${mode}`
})
