// Minimal test runner for suites that run inside the Godot JavaScript runtime.
import { Node } from 'godot'

export type RuntimeCase = readonly [
  name: string,
  run: () => unknown | Promise<unknown>,
]

/** Create the scene script that runs `cases` and quits Godot. */
export function createSuite(cases: () => readonly RuntimeCase[]): typeof Node {
  return class RuntimeSuite extends Node {
    _ready(): void {
      void this.run()
    }

    private async run(): Promise<void> {
      let passed = 0
      let failed = 0
      for (const [name, run] of cases()) {
        const start = Date.now()
        try {
          const detail = await run()
          passed++
          console.log(
            `[runtime-suite] ok ${name} (${Date.now() - start} ms)${
              detail === undefined ? '' : ` ${String(detail)}`
            }`,
          )
        } catch (error) {
          failed++
          console.log(
            `[runtime-suite] FAILED ${name}: ${
              error instanceof Error
                ? `${error.name}: ${error.message}\n${error.stack}`
                : String(error)
            }`,
          )
        }
      }
      console.log(`[runtime-suite] DONE passed=${passed} failed=${failed}`)
      this.get_tree().quit(failed === 0 ? 0 : 1)
    }
  }
}
