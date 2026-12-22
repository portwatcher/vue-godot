/** A small `godot` module; tests set `globalThis.__godotHost`. */
const GODOT_MOCK_URL = 'mock:godot'

export function resolve(specifier, context, nextResolve) {
  return specifier === 'godot'
    ? { url: GODOT_MOCK_URL, shortCircuit: true }
    : nextResolve(specifier, context)
}

export function load(url, context, nextLoad) {
  if (url !== GODOT_MOCK_URL) return nextLoad(url, context)
  return {
    format: 'module',
    shortCircuit: true,
    source: `
      const host = () => globalThis.__godotHost ?? {}
      export const OS = {
        get_name: () => host().name ?? 'Windows',
        has_environment: (name) => name in (host().environment ?? {}),
        get_environment: (name) => host().environment?.[name] ?? '',
      }
      export const DirAccess = {
        open: () => ({ read_link: () => host().link ?? '' }),
      }
      export const FileAccess = {
        file_exists: () => host().file !== undefined,
        get_file_as_string: () => host().file ?? '',
      }
    `,
  }
}
