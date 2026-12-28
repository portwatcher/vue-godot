/** What Vue tells its developer tools: the apps that are open. Vue looks for this object once, when it is loaded. */
interface VueApp {
  config: { errorHandler?: (error: unknown, instance: unknown, info: string) => void }
  unmount(): void
}

export class VueApps {
  private readonly apps = new Set<VueApp>()
  private readonly handlers = new Map<VueApp, VueApp['config']['errorHandler']>()
  private caught: unknown[] | null = null

  constructor() {
    const nothing = (): void => {}
    const hook = {
      enabled: true,
      on: nothing,
      once: nothing,
      off: nothing,
      emit: (event: string, app: VueApp) => {
        if (event === 'app:init') {
          this.apps.add(app)
          if (this.caught) this.watch(app)
        } else if (event === 'app:unmount') {
          this.apps.delete(app)
          this.handlers.delete(app)
        }
      },
    }
    ;(globalThis as Record<string, unknown>)['__VUE_DEVTOOLS_GLOBAL_HOOK__'] ??= hook
  }

  private watch(app: VueApp): void {
    const { config } = app
    this.handlers.set(app, config.errorHandler)
    // Without a handler the first error would end the update in the middle, and Vue could not go back.
    config.errorHandler = (error, instance, info) => {
      this.caught?.push(error)
      this.handlers.get(app)?.(error, instance, info)
    }
  }

  /** From now on, errors of components come here. */
  catchErrors(): void {
    this.release()
    this.caught = []
    for (const app of this.apps) this.watch(app)
  }

  get hasErrors(): boolean {
    return !!this.caught?.length
  }

  /** The errors since `catchErrors`. The handlers of the app are there again. */
  release(): unknown[] {
    const errors = this.caught ?? []
    this.caught = null
    for (const [app, handler] of this.handlers) app.config.errorHandler = handler
    this.handlers.clear()
    return errors
  }

  unmountAll(report: (error: unknown) => void): void {
    for (const app of [...this.apps]) {
      try {
        app.unmount()
      } catch (error) {
        report(error)
      }
    }
    this.apps.clear()
  }
}
