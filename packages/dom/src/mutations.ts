import { reportError } from './env.js'
import type { Node } from './tree.js'

export interface MutationRecord {
  type: 'attributes' | 'characterData' | 'childList'
  target: Node
  addedNodes: Node[]
  removedNodes: Node[]
  /** What stood beside the added or removed nodes. */
  previousSibling: Node | null
  nextSibling: Node | null
  attributeName: string | null
  oldValue: string | null
}
export interface MutationObserverInit {
  attributes?: boolean
  attributeFilter?: string[]
  characterData?: boolean
  childList?: boolean
  subtree?: boolean
}

type Change = Pick<MutationRecord, 'type' | 'target'> & Partial<MutationRecord>

/** How many targets wait for each kind of change is checked at every write, so an app without observers pays one read. */
export const mutations = {
  waiting: { attributes: 0, characterData: 0, childList: 0 },
  /** By target, because an app can have hundreds of observers, and each change concerns only those around it. */
  observers: new Map<Node, MutationObserver[]>(),
  record(change: Change): void {
    let full: MutationRecord | undefined
    for (let node: Node | null = change.target; node; node = node.parentNode) {
      for (const observer of this.observers.get(node) ?? []) {
        if (!observer._wants(change, node)) continue
        full ??= { addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: null, oldValue: null, ...change }
        observer._offer(full)
      }
    }
  },
}

const KINDS = ['attributes', 'characterData', 'childList'] as const

export class MutationObserver {
  private readonly targets = new Map<Node, MutationObserverInit>()
  private queue: MutationRecord[] = []

  constructor(private readonly callback: (records: MutationRecord[], observer: MutationObserver) => void) {}

  observe(target: Node, options: MutationObserverInit): void {
    this.forget(target)
    this.targets.set(target, options)
    mutations.observers.set(target, [...(mutations.observers.get(target) ?? []), this])
    for (const kind of KINDS) mutations.waiting[kind] += Number(asks(options, kind))
  }
  disconnect(): void {
    for (const target of this.targets.keys()) this.forget(target)
    this.queue = []
  }
  takeRecords(): MutationRecord[] {
    const records = this.queue
    this.queue = []
    return records
  }
  /** @internal `node` is a target of this observer: what changed, or something around it. */
  _wants(change: Change, node: Node): boolean {
    const options = this.targets.get(node)
    if (!options || (node !== change.target && !options.subtree) || !asks(options, change.type)) return false
    return change.type !== 'attributes' || (options.attributeFilter?.includes(change.attributeName ?? '') ?? true)
  }
  /** @internal */
  _offer(record: MutationRecord): void {
    // It can observe both an element and one around it.
    if (this.queue.at(-1) === record || this.queue.push(record) > 1) return
    void Promise.resolve().then(() => {
      const records = this.takeRecords()
      if (!records.length) return
      try {
        this.callback(records, this)
      } catch (error) {
        reportError(error)
      }
    })
  }
  private forget(target: Node): void {
    const options = this.targets.get(target)
    if (!options) return
    this.targets.delete(target)
    const others = mutations.observers.get(target)?.filter((observer) => observer !== this)
    if (others?.length) mutations.observers.set(target, others)
    else mutations.observers.delete(target)
    for (const kind of KINDS) mutations.waiting[kind] -= Number(asks(options, kind))
  }
}

function asks(options: MutationObserverInit, kind: MutationRecord['type']): boolean {
  return Boolean(kind === 'attributes' ? (options.attributeFilter ?? options.attributes) : options[kind])
}
