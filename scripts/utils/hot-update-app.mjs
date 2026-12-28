// A project whose app runs in Godot without a window while its source files change. An autoload in GDScript, which knows
// nothing of the JavaScript, says what the app shows and presses its buttons.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { writeWhole } from '../../packages/cli/dist/dev/output.js'
import { delay, godotCommandArguments, stopProcess, waitFor } from '../smoke-utils.mjs'

const PROBE = `extends Node

var shown := ""
var asked := ""

func _ready() -> void:
\tprocess_mode = Node.PROCESS_MODE_ALWAYS
\tprocess_priority = 1000

func _texts(node: Node, found: Array) -> Array:
\tif node is CanvasItem and not node.visible:
\t\treturn found
\tif node.is_class("CssSurface"):
\t\tfor run in node.get_used_fonts():
\t\t\tfound.append(run.text)
\telif "text" in node and str(node.text) != "":
\t\tfound.append(str(node.text))
\tfor child in node.get_children(true):
\t\t_texts(child, found)
\treturn found

func _press(node: Node, text: String) -> bool:
\tif node is BaseButton and _texts(node, []).has(text):
\t\tnode.pressed.emit()
\t\treturn true
\tfor child in node.get_children(true):
\t\tif _press(child, text):
\t\t\treturn true
\treturn false

func _process(_delta: float) -> void:
\tvar scene := get_tree().current_scene
\tif scene == null:
\t\treturn
\tvar panel := get_tree().root.get_node_or_null("VueGodotDevError")
\tvar now := JSON.stringify({ "texts": _texts(scene, []), "error": "" if panel == null else "\\n".join(_texts(panel, [])) })
\tif now != shown:
\t\tshown = now
\t\tprint("[probe] %d %s" % [Time.get_unix_time_from_system() * 1000.0, now])
\tif not FileAccess.file_exists("res://probe.json"):
\t\treturn
\tvar text := FileAccess.get_file_as_string("res://probe.json")
\tif text == asked or text == "":
\t\treturn
\tasked = text
\tvar order = JSON.parse_string(text)
\tvar answer = null
\tmatch order.name:
\t\t"press":
\t\t\tanswer = scene.press(order.text) if scene.has_method("press") else _press(scene, order.text)
\t\t"look":
\t\t\tanswer = scene.look()
\t\t"count":
\t\t\tanswer = {
\t\t\t\t"nodes": Performance.get_monitor(Performance.OBJECT_NODE_COUNT),
\t\t\t\t"objects": Performance.get_monitor(Performance.OBJECT_COUNT),
\t\t\t\t"orphans": Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT),
\t\t\t\t"memory": Performance.get_monitor(Performance.MEMORY_STATIC),
\t\t\t}
\t\t"meta":
\t\t\tanswer = Engine.get_meta(order.key, null)
\t\t"quit":
\t\t\tget_tree().quit()
\tprint("[answer] %s" % JSON.stringify({ "id": order.id, "value": answer }))
`

export function addProbe(projectDir) {
  fs.writeFileSync(path.join(projectDir, 'probe.gd'), PROBE)
  const settings = path.join(projectDir, 'project.godot')
  const text = fs.readFileSync(settings, 'utf-8')
  if (!text.includes('probe.gd')) fs.writeFileSync(settings, `${text}\n[autoload]\n\nProbe="*res://probe.gd"\n`)
}

export class RunningApp {
  output = ''
  /** What the probe saw last. */
  texts = []
  error = ''
  /** When the app showed it, in milliseconds since 1970. */
  shownAt = 0
  #answers = new Map()
  #next = 0
  #rest = ''

  constructor(godot, projectDir, args = []) {
    this.projectDir = projectDir
    fs.rmSync(path.join(projectDir, 'probe.json'), { force: true })
    this.child = spawn(godot, godotCommandArguments(['--headless', '--path', projectDir, ...args]), {
      cwd: projectDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream.setEncoding('utf-8')
      stream.on('data', (text) => this.#read(text))
    }
  }

  #read(text) {
    this.output += text
    const lines = (this.#rest + text).split('\n')
    this.#rest = lines.pop()
    for (const line of lines) {
      const probe = /^\[probe\] (\d+) (.*)$/.exec(line.trimEnd())
      if (probe) {
        this.shownAt = Number(probe[1])
        Object.assign(this, JSON.parse(probe[2]))
      }
      const answer = /^\[answer\] (.*)$/.exec(line.trimEnd())
      if (answer) {
        const { id, value } = JSON.parse(answer[1])
        this.#answers.set(id, value)
      }
    }
  }

  async #until(predicate, description, timeout) {
    try {
      await waitFor(() => predicate() || this.child.exitCode !== null, description, timeout)
      if (!predicate()) throw new Error(`Godot ended before: ${description}`)
    } catch (error) {
      throw new Error(`${error.message}\nIt shows ${JSON.stringify(this.texts)} and the error ${JSON.stringify(this.error)}\n${this.output.slice(-6000)}`)
    }
  }

  /** Waits until the app shows all of these texts, and an error or none. */
  shows(texts, { error = '', timeout = 6_000 } = {}) {
    const wanted = [texts].flat()
    const fits = () => wanted.every((text) => this.texts.includes(text)) && (error ? this.error.includes(error) : this.error === '')
    return this.#until(fits, `the app shows ${JSON.stringify(wanted)} and ${error ? `the error ${error}` : 'no error'}`, timeout)
  }

  async ask(name, more = {}) {
    const id = String(++this.#next)
    const file = path.join(this.projectDir, 'probe.json')
    writeWhole(file, JSON.stringify({ id, name, ...more }))
    await this.#until(() => this.#answers.has(id), `an answer to ${name}`, 5_000)
    return this.#answers.get(id)
  }

  async press(text) {
    if (!(await this.ask('press', { text }))) throw new Error(`No button ${text}. The app shows ${JSON.stringify(this.texts)}`)
  }

  async settle(milliseconds = 200) {
    await delay(milliseconds)
  }

  stop() {
    return stopProcess(this.child)
  }
}
