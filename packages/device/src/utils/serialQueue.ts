/** Runs one task after the other, for example for screens of the system. */
export function createSerialQueue(): <TResult>(task: () => Promise<TResult>) => Promise<TResult> {
  let last: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = last.then(task, task)
    last = next.catch(() => undefined)
    return next
  }
}
