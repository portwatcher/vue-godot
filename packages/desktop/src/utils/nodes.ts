// Node liveness checks shared by the desktop layer.
import * as godot from 'godot'

/** The runtime's `is_instance_valid` utility function, when it exports one. */
function instanceValid(value: object): boolean {
  const check = (godot as unknown as Record<string, unknown>)['is_instance_valid']
  return typeof check === 'function' ? (check as (value: unknown) => unknown)(value) === true : true
}

/**
 * False for a node that is freed or not inside the scene tree, for example a
 * 3D model between leaving the tree and the next Vue update. Reading its
 * global transform would raise `Condition "!is_inside_tree()"`.
 */
export function isNodeInTree(node: { is_inside_tree(): boolean } | null | undefined): boolean {
  if (!node) return false
  try {
    return instanceValid(node) && node.is_inside_tree()
  } catch {
    return false // a freed object's wrapper throws
  }
}
