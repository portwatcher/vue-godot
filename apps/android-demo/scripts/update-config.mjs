// Writes res://vue_godot_update.json for an export. The key pair is only for this demo: it is made
// at the first export and stays in build/, so it signs nothing else.
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const APP = 'org.vuegodot.androiddemo'
const keyFile = path.join(projectDir, 'build/update-key.json')

export function updateKey() {
  if (!fs.existsSync(keyFile)) {
    const pair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    fs.mkdirSync(path.dirname(keyFile), { recursive: true })
    fs.writeFileSync(keyFile, JSON.stringify(pair), { mode: 0o600 })
  }
  return JSON.parse(fs.readFileSync(keyFile, 'utf-8'))
}

/** A real app makes nativeId from everything that a pack cannot replace. */
export const updateConfig = (version) => ({
  app: APP, version, name: `demo-${version}`, nativeId: 'demo-native-1', publicKeys: [updateKey().publicKey],
})

export function writeUpdateConfig(version) {
  fs.writeFileSync(path.join(projectDir, 'vue_godot_update.json'), `${JSON.stringify(updateConfig(version), null, 2)}\n`)
}
