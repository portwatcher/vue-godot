import { DirAccess, FileAccess, OS } from 'godot'

/** The part of a zoneinfo path that is the IANA name. */
function zoneFromPath(path: string): string | undefined {
  return /zoneinfo(?:\.default)?\/(?:posix\/|right\/)?(.+)$/.exec(
    path.trim(),
  )?.[1]
}

function environmentZone(): string | undefined {
  return OS.has_environment('TZ')
    ? OS.get_environment('TZ').replace(/^:/, '') || undefined
    : undefined
}

function linkedZone(): string | undefined {
  const directory = DirAccess.open('/etc')
  if (!directory) return undefined
  const link = directory.read_link('/etc/localtime')
  return link ? zoneFromPath(link) : undefined
}

function fileZone(): string | undefined {
  const file = '/etc/timezone'
  return FileAccess.file_exists(file)
    ? FileAccess.get_file_as_string(file).trim() || undefined
    : undefined
}

/**
 * The IANA zone of the device, when Godot can read it. Only macOS, iOS and Linux
 * have the files; other systems return `undefined`.
 */
export function systemTimeZone(): string | undefined {
  const sources = ['macOS', 'iOS', 'Linux'].includes(OS.get_name())
    ? [environmentZone, linkedZone, fileZone]
    : [environmentZone]
  for (const source of sources) {
    const zone = source()
    if (zone) return zone
  }
  return undefined
}
