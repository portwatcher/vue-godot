import { type TurboModule, TurboModuleRegistry } from 'react-native'

export interface Spec extends TurboModule {
  /** Milliseconds, the clock of the turns below. */
  now(): number
  /** Starts or stops the records of both threads. It has to be called from the script, whose thread is one of the two. */
  watch(on: boolean): boolean
  /** All turns so far as JSON, `{ script: [[start, end, cpu], …], main: […] }` in milliseconds. */
  turns(): string
  /** Ends when the main thread has shown everything that the script has given it. */
  frame(): Promise<void>
  /** The views of the window. Proves that all rows exist. */
  views(): number
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeRace')
