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

/** `active` is checked at every write, so an app without observers pays one read. */
export const mutations = {
  active: false,
  observers: new Set<MutationObserver>(),
  record(change: Pick<MutationRecord, 'type' | 'target'> & Partial<MutationRecord>): void {
    const full: MutationRecord = { addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: null, oldValue: null, ...change }
    for (const observer of this.observers) observer._offer(full)
  },
}

export class MutationObserver {
  private readonly targets = new Map<Node, MutationObserverInit>()
  private queue: MutationRecord[] = []

  constructor(private readonly callback: (records: MutationRecord[], observer: MutationObserver) => void) {}

  observe(target: Node, options: MutationObserverInit): void {
    this.targets.set(target, options)
    mutations.observers.add(this)
    mutations.active = true
  }
  disconnect(): void {
    this.targets.clear()
    this.queue = []
    mutations.observers.delete(this)
    mutations.active = mutations.observers.size > 0
  }
  takeRecords(): MutationRecord[] {
    const records = this.queue
    this.queue = []
    return records
  }
  /** @internal */
  _offer(record: MutationRecord): void {
    if (!this.wants(record)) return
    if (this.queue.push(record) > 1) return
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
  private wants(record: MutationRecord): boolean {
    for (let node: Node | null = record.target; node; node = node.parentNode) {
      const options = this.targets.get(node)
      if (!options || (node !== record.target && !options.subtree)) continue
      if (record.type === 'childList' && options.childList) return true
      if (record.type === 'characterData' && options.characterData) return true
      if (record.type === 'attributes' && (options.attributeFilter?.includes(record.attributeName ?? '') ?? options.attributes)) return true
    }
    return false
  }
}
