import { DirAccess, Engine, FileAccess, SceneTree, type Window } from 'godot'
import type { CookieStore } from '../cookies.js'

/** A store for `keepCookies`: a plain file, so do not keep a secret in a cookie. */
export function createCookieFile(path = 'user://cookies.json'): CookieStore {
  const next = `${path}.new`
  return {
    read() {
      // An end of the process between the two steps of a write can leave only the new file.
      const file = [path, next].find((name) => FileAccess.file_exists(name))
      return file ? FileAccess.get_file_as_string(file) : null
    },
    write(text) {
      const file = FileAccess.open(next, FileAccess.ModeFlags.WRITE)
      if (!file) throw new Error(`Cannot write ${next}`)
      const written = file.store_string(text)
      file.close()
      if (!written) throw new Error(`Cannot write ${next}`)
      const error = DirAccess.rename_absolute(next, path)
      if (error) throw new Error(`Cannot replace ${path} (${error})`)
    },
    onLeave(save) {
      const tree = Engine.get_main_loop()
      if (!(tree instanceof SceneTree)) return
      // Android and iOS take the focus before they stop the app.
      const root = tree.root as Window
      root.focus_exited.connect(save)
      root.tree_exiting.connect(save)
    },
  }
}
