/** Runs transitions to the given styles and resolves at their end, also when one never starts. */
export function animate(moves: { element: HTMLElement | null | undefined; transform?: string; opacity?: string }[], duration: number, easing: string): Promise<void> {
  const shown = moves.flatMap(({ element, ...to }) => (element ? [{ element, to }] : []))
  if (!shown.length) return Promise.resolve()
  // The place where each one starts has to be known before the transition begins.
  for (const { element } of shown) void element.offsetWidth
  for (const { element, to } of shown) {
    element.style.transition = `transform ${duration}ms ${easing}, opacity ${duration}ms ${easing}`
    if (to.transform !== undefined) element.style.transform = to.transform
    if (to.opacity !== undefined) element.style.opacity = to.opacity
  }
  return new Promise((done) => {
    const [{ element }] = shown
    const end = (event?: Event): void => {
      if (event && event.target !== element) return
      clearTimeout(timer)
      element.removeEventListener('transitionend', end)
      for (const { element } of shown) element.style.transition = ''
      done()
    }
    const timer = setTimeout(end, duration + 250)
    element.addEventListener('transitionend', end)
  })
}

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
