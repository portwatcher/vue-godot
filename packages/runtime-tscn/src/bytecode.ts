import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  commonJsBundleBanner,
  hasCommonJsBundleBanner,
} from './bundle-format.js'

/** godot-js-runtime looks for the bytecode of `app.js` in `app.js.qbc`. */
export const bytecodeSuffix = '.qbc' as const

const addonDirectory = 'addons/godot_js_runtime'
const doneMarker = '[vue-godot] BYTECODE_COMPILED'

export interface BytecodeOptions {
  /** The Godot editor executable. Default: the variable `GODOT_BIN`. */
  godot?: string
  /** The folder with `project.godot`. Default: found from the output folder. */
  project?: string
  /**
   * `omit` replaces each `.js` file with a short text after the compilation.
   * The app starts sooner and uses less memory, because the runtime reads the
   * whole source only to compare it with the bytecode. Such an app runs only
   * with the version of godot-js-runtime that made the bytecode.
   * Default: `keep`.
   */
  source?: 'keep' | 'omit'
}

interface CompileJob {
  source: string
  resource: string
  standIn: string
}

// Runs in Godot, because only the engine in the add-on writes bytecode that
// the same engine can read.
const compileScript = `extends SceneTree

func _init() -> void:
	var info: Object = ClassDB.instantiate("GodotJavaScriptRuntimeInfo")
	var known: int = info.get_method_argument_count("compile_bytecode") if info != null and info.has_method("compile_bytecode") else 0
	for job: Dictionary in JSON.parse_string(FileAccess.get_file_as_string("res://jobs.json")):
		var arguments := [FileAccess.get_file_as_string(job.source), job.resource]
		if job.standIn != "":
			arguments.append(job.standIn)
		if known < arguments.size():
			printerr("The installed godot-js-runtime cannot compile this bytecode. Install a newer version.")
			quit(1)
			return
		var bytes: PackedByteArray = info.callv("compile_bytecode", arguments)
		var output := FileAccess.open(job.source + "${bytecodeSuffix}", FileAccess.WRITE)
		if bytes.is_empty() or output == null or not output.store_buffer(bytes):
			printerr("No bytecode for " + job.source)
			quit(1)
			return
		output.close()
	print("${doneMarker}")
	quit()
`

function findProject(directory: string): string | undefined {
  for (let current = path.resolve(directory); ; ) {
    if (fs.existsSync(path.join(current, 'project.godot'))) return current
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** The text that an app without the source of `resource` has in its place. */
function standInFor(resource: string, source: string): string {
  const hash = createHash('sha256').update(source).digest('hex')
  const message =
    `${resource} has only bytecode, which another version of godot-js-runtime made. ` +
    'Build the app again with the version that it contains.'
  const map =
    /\n\/\/# sourceMappingURL=(?!data:)\S+\s*$/.exec(source)?.[0] ?? ''
  const banner = hasCommonJsBundleBanner(source)
    ? `${commonJsBundleBanner}\n`
    : ''
  return `${banner}// ${hash}\nthrow new Error(${JSON.stringify(message)})${map}\n`
}

/**
 * Compiles CommonJS bundles and ES modules of a Godot project to `<file>.qbc`
 * with the godot-js-runtime add-on of that project. Godot runs headless in a
 * temporary project, so nothing of the app itself starts.
 */
export function compileBytecode(
  files: readonly string[],
  options: { godot: string; project: string } & BytecodeOptions,
): void {
  const project = path.resolve(options.project)
  const jobs = files.map((file): CompileJob => {
    const relative = path.relative(project, path.resolve(file))
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`${file} is outside the Godot project ${project}`)
    }
    const resource = `res://${relative.split(path.sep).join('/')}`
    return {
      source: path.resolve(file),
      resource,
      standIn:
        options.source === 'omit'
          ? standInFor(resource, fs.readFileSync(file, 'utf-8'))
          : '',
    }
  })
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-bytecode-'))
  try {
    fs.mkdirSync(path.join(work, 'addons'))
    fs.symlinkSync(
      path.join(project, addonDirectory),
      path.join(work, addonDirectory),
      'junction',
    )
    fs.mkdirSync(path.join(work, '.godot'))
    for (const [name, content] of [
      ['project.godot', 'config_version=5\n'],
      [
        '.godot/extension_list.cfg',
        `res://${addonDirectory}/godot_js_runtime.gdextension\n`,
      ],
      ['jobs.json', JSON.stringify(jobs)],
      ['compile.gd', compileScript],
    ]) {
      fs.writeFileSync(path.join(work, name), content)
    }
    const result = spawnSync(
      options.godot,
      [
        '--headless',
        '--audio-driver',
        'Dummy',
        '--path',
        work,
        '--script',
        'res://compile.gd',
      ],
      { encoding: 'utf-8', timeout: 120_000 },
    )
    if (result.error || !result.stdout.includes(doneMarker)) {
      throw new Error(
        `Godot could not compile the bytecode: ${result.error?.message ?? ''}\n${result.stdout}${result.stderr}`,
      )
    }
    for (const { source, standIn } of jobs) {
      if (standIn) fs.writeFileSync(source, standIn)
    }
  } finally {
    // Remove the link itself first, so that nothing follows it into the project.
    fs.rmSync(path.join(work, addonDirectory), { force: true })
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** Godot matches export filters without case; `*` also matches `/`. */
function matchesFilter(filter: string, file: string): boolean {
  return filter.split(',').some((pattern) =>
    new RegExp(
      `^${pattern
        .trim()
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')}$`,
      'i',
    ).test(file),
  )
}

/** Presets that would export only the source of `script`. */
function presetsWithoutBytecode(project: string, script: string): string[] {
  const bytecode = `${path.relative(project, script).split(path.sep).join('/')}${bytecodeSuffix}`
  const file = path.join(project, 'export_presets.cfg')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf-8')
    .split(/^(?=\[preset\.\d+\]\s*$)/m)
    .filter(
      (preset) =>
        preset.startsWith('[preset.') &&
        !matchesFilter(
          /^include_filter="(.*)"/m.exec(preset)?.[1] ?? '',
          bytecode,
        ),
    )
    .map((preset) => /^name="(.*)"/m.exec(preset)?.[1] ?? '?')
}

// Structural subsets of the Rollup/Rolldown types; see bundle-format.ts.
interface OutputLike {
  type: string
  fileName: string
  code?: string
}

interface PluginContextLike {
  meta: { watchMode?: boolean }
  warn(message: string): void
  error(message: string): never
}

/** The Vite/Rollup plugin returned by {@link precompiledBytecode}. */
export interface PrecompiledBytecodePlugin {
  name: string
  apply: 'build'
  enforce: 'post'
  writeBundle: {
    order: 'post'
    sequential: true
    handler(
      this: PluginContextLike,
      options: { dir?: string; format?: string },
      bundle: Record<string, OutputLike>,
    ): void
  }
}

/**
 * Vite (and Rollup/Rolldown) plugin that writes `<chunk>.qbc` next to every
 * chunk. godot-js-runtime then starts without parsing the source. For CommonJS
 * output, use it after `commonJsBundleFormat()`. The `.js` files stay necessary: the
 * runtime compares them with the bytecode, and uses the source when the
 * bytecode does not belong to its engine version or to the source.
 *
 * Without a Godot executable the build only warns, and in watch mode the
 * plugin does nothing.
 */
export function precompiledBytecode(
  options: BytecodeOptions = {},
): PrecompiledBytecodePlugin {
  return {
    name: 'vue-godot:precompiled-bytecode',
    apply: 'build',
    enforce: 'post',
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir, format }, bundle) {
        if (this.meta.watchMode || !dir) return
        const files = Object.keys(bundle)
          .map((name) => bundle[name])
          .filter(
            ({ type, code }) =>
              type === 'chunk' &&
              (format === 'es' || hasCommonJsBundleBanner(code ?? '')),
          )
          .map(({ fileName }) => path.join(dir, fileName))
        if (files.length === 0) return

        const godot = options.godot ?? process.env.GODOT_BIN
        const project = options.project ?? findProject(dir)
        const missing = !godot
          ? 'set GODOT_BIN or the option godot'
          : !project
            ? `there is no project.godot above ${dir}`
            : !fs.existsSync(path.join(project, addonDirectory))
              ? `${addonDirectory} is not installed in ${project}`
              : undefined
        if (missing || !godot || !project) {
          this.warn(`No bytecode, the app will compile its source: ${missing}.`)
          return
        }
        try {
          compileBytecode(files, { ...options, godot, project })
        } catch (error) {
          this.error(error instanceof Error ? error.message : String(error))
        }
        const presets = presetsWithoutBytecode(project, files[0])
        if (presets.length > 0) {
          this.warn(
            `Add *${bytecodeSuffix} to the export filter for non-resource files of: ${presets.join(', ')}. ` +
              'Without it these exports contain only the source.',
          )
        }
      },
    },
  }
}
