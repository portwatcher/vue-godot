export function officialGodotAssetUrl(version, filename) {
  return `https://github.com/godotengine/godot-builds/releases/download/${version}/${filename}`
}

export function macosEditorFilename(version, arch) {
  return `Godot_v${version}_macos.${arch}.zip`
}

export function editorLayout(version, universalMac) {
  const editors = {
    'linux-x86_64': {
      filename: `Godot_v${version}_linux.x86_64.zip`,
      executable: `Godot_v${version}_linux.x86_64`,
    },
    'windows-x86_64': {
      filename: `Godot_v${version}_win64.exe.zip`,
      executable: `Godot_v${version}_win64_console.exe`,
    },
  }
  for (const arch of universalMac ? ['universal'] : ['arm64', 'x86_64']) {
    editors[`macos-${arch}`] = {
      filename: macosEditorFilename(version, arch),
      executable: 'Godot.app/Contents/MacOS/Godot',
    }
  }
  return editors
}

export function editorPlatformKey(editors, platform, arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x86_64'
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    if (Object.hasOwn(editors, 'macos-universal')) return 'macos-universal'
    return arch === 'arm64' ? 'macos-arm64' : 'macos-x86_64'
  }
  if (platform === 'win32' && arch === 'x64') return 'windows-x86_64'
  throw new Error(
    `No pinned official Godot editor is configured for ${platform}:${arch}`,
  )
}
