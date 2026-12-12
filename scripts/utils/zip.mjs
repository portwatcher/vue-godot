import { spawnSync } from 'node:child_process'

export function runChecked(command, args, label, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf-8',
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (${String(result.status)})\n${result.stdout ?? ''}${result.stderr ?? ''}`,
    )
  }
  return result
}

export function resolveZipExtractionCommand(plan, platform = process.platform) {
  if (platform === 'win32') {
    return {
      command: 'powershell.exe',
      arguments: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:GODOT_SETUP_ARCHIVE_PATH, $env:GODOT_SETUP_DESTINATION_PATH)",
      ],
      environment: {
        GODOT_SETUP_ARCHIVE_PATH: plan.archivePath,
        GODOT_SETUP_DESTINATION_PATH: plan.destinationPath,
      },
    }
  }
  return {
    command: 'unzip',
    arguments: ['-q', plan.archivePath, '-d', plan.destinationPath],
    environment: {},
  }
}

export function extractZip(archivePath, destinationPath, label) {
  const extraction = resolveZipExtractionCommand({
    archivePath,
    destinationPath,
  })
  runChecked(extraction.command, extraction.arguments, label, {
    env: { ...process.env, ...extraction.environment },
    timeout: 10 * 60_000,
  })
}

export function zipEntries(archivePath) {
  const [command, flag] =
    process.platform === 'win32' ? ['tar.exe', '-tf'] : ['unzip', '-Z1']
  const result = runChecked(
    command,
    [flag, archivePath],
    `Archive listing for ${archivePath}`,
    {
      timeout: 60_000,
      maxBuffer: 128 * 1024 * 1024,
    },
  )
  return result.stdout.split(/\r?\n/).filter(Boolean)
}
