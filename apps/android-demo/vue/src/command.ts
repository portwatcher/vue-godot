import { watch } from 'vue'
import { report } from './report'

export interface CommandProps {
  command: { name: string } | null
}

/** Run an action from a button or from a `vgdemo://run/…` link; failures are reported. */
export function useActions(props: CommandProps, actions: Record<string, () => unknown>) {
  const run = async (name: string) => {
    try {
      await actions[name]?.()
    } catch (error) {
      const { message, reason, code } = error as { message?: string; reason?: string; code?: string }
      report('failed', { action: name, reason: reason ?? code, message })
    }
  }
  watch(
    () => props.command,
    (command) => {
      if (command) void run(command.name)
    },
    { immediate: true },
  )
  return run
}
