// `godot` module for the native-backed Vue run: the node tree, text and
// properties live in native code (harness/model.h), as in Godot; every node
// operation of the renderer is one native call. Wrappers are cached by id, as
// the runtime caches one wrapper per Godot object. Everything else comes from
// the repository's mock.
export * from '../build/godot-mock.mjs'

const n = globalThis.__n
const wrappers = new Map()
const wrap = (id) => (id < 0 ? null : (wrappers.get(id) ?? null))

export class Node {
  constructor(name = 'Node') {
    this.__id = n.tNew()
    wrappers.set(this.__id, this)
    this.name = String(name)
    this.queuedFree = false
    this.meta = null
  }
  has_method(name) {
    return n.tHasMethod(this.__id, name) === 1
  }
  set(key, value) {
    n.tProp(this.__id, key, typeof value === 'number' ? value : 1)
  }
  get(key) {
    return n.tProp(this.__id, key)
  }
  add_child(child) {
    n.tAdd(this.__id, child.__id)
  }
  remove_child(child) {
    n.tRemove(this.__id, child.__id)
  }
  move_child(child, toIndex) {
    n.tMove(this.__id, child.__id, toIndex)
  }
  get_parent() {
    return wrap(n.tParent(this.__id))
  }
  get_index() {
    return n.tIndex(this.__id)
  }
  get_child_count() {
    return n.tCount(this.__id)
  }
  get_child(index) {
    return wrap(n.tChild(this.__id, index))
  }
  queue_free() {
    n.tFree(this.__id)
    wrappers.delete(this.__id)
    this.queuedFree = true
  }
  set_meta(key, value) {
    ;(this.meta ??= new Map()).set(String(key), value)
  }
  get_meta(key) {
    return this.meta?.get(String(key))
  }
  is_inside_tree() {
    return n.tParent(this.__id) >= 0
  }
  get_name() {
    return this.name
  }
  get_path() {
    return '/' + this.name
  }
  connect() {}
  disconnect() {}
  get children() {
    const out = []
    const count = n.tCount(this.__id)
    for (let index = 0; index < count; index++)
      out.push(wrap(n.tChild(this.__id, index)))
    return out
  }
}

export class Label extends Node {
  constructor(name = 'Label') {
    super(name)
  }
  set text(value) {
    n.tSetText(this.__id, String(value))
  }
  get text() {
    return ''
  }
  get item() {
    return n.tProp(this.__id, 'item')
  }
}

export const ClassDB = {
  can_instantiate() {
    return true
  },
  instantiate(tag) {
    return tag === 'Label' ? new Label(tag) : new Node(tag)
  },
}
