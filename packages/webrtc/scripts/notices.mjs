// Writes THIRD_PARTY_NOTICES.md and licenses/ of the add-on from Cargo.lock and the sources of the crates.
//
//   node scripts/notices.mjs           after a change of Cargo.lock or of the Rust version
//
// Many crates have the same text apart from the line of the copyright. The file for a license has each text once, with
// the crates that it is for.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinnedRustc } from '../../../scripts/utils/rust-addon.mjs'
import { repoRoot } from '../../../scripts/smoke-utils.mjs'
import { PATCHED_CRATES, preparePatchedCrates } from './patched-crates.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = path.join(root, 'native/core/Cargo.toml')
const addon = path.join(root, 'addon/vuegodot_webrtc')
const licenses = path.join(addon, 'licenses')
const PLATFORMS = ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'aarch64-linux-android', 'x86_64-linux-android', 'aarch64-apple-ios', 'x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc']
/** The first one that a crate offers. */
const PREFERRED = ['MIT', 'ISC', 'BSD-3-Clause', 'Apache-2.0']
/** Crates without a text of their own, from the repository of another one here. */
const SAME_REPOSITORY = {
  is: 'str0m',
  'str0m-proto': 'str0m',
  'str0m-aws-lc-rs': 'str0m',
}

/** The same for crates that no other one has the text of. It comes from the repository, and the copyright from the sources. */
const OWN_TEXT = /^(stun|turn)-/
const ownText = path.join(root, 'native/licenses/stun-and-turn-proto-MIT.txt')

const cargo = (...args) =>
  execFileSync('cargo', [...args, '--locked', '--manifest-path', manifest], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })

await preparePatchedCrates()
const { packages } = JSON.parse(cargo('metadata', '--format-version', '1'))
const patchOf = ({ name }) => PATCHED_CRATES.find((one) => one.name === name)
// Ours has no source, and a patched one has none either.
const crates = packages.filter((one) => one.source || patchOf(one)).sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1))
const shipped = new Set(
  PLATFORMS.flatMap((platform) => cargo('tree', '-e', 'normal', '--prefix', 'none', '--target', platform).split('\n'))
    .map((line) => line.replace(/^(\S+) v(\S+).*/, '$1 $2')),
)

function textsOf(crate) {
  if (OWN_TEXT.test(crate.name)) return [fs.readFileSync(ownText, 'utf8').trim()]
  const folder = path.dirname(crate.manifest_path)
  const files = fs.readdirSync(folder).filter((file) => /^(licen[sc]e|copying|copyright|notice)/i.test(file) && !/apache/i.test(file))
  const own = files.filter((file) => /mit/i.test(file))
  // A crate with a choice needs only one text. All of them, where every one counts.
  const chosen = / AND /.test(crate.license) || own.length === 0 ? files : own
  const all = chosen.length > 0 ? chosen : fs.readdirSync(folder).filter((file) => /apache/i.test(file))
  const paths = all.map((file) => path.join(folder, file))
  const inside = paths.flatMap((file) => (fs.statSync(file).isDirectory() ? fs.readdirSync(file).map((name) => path.join(file, name)) : [file]))
  return inside.map((file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim())
}

const nameOf = ({ name, version }) => `${name} ${version}`
const groups = new Map()
for (const crate of crates.filter((one) => shipped.has(nameOf(one)))) {
  const source = SAME_REPOSITORY[crate.name] ? crates.find(({ name }) => name === SAME_REPOSITORY[crate.name]) : crate
  const texts = textsOf(source)
  if (texts.length === 0) throw new Error(`${nameOf(crate)} (${crate.license}) has no license text: ${crate.repository}`)
  for (const text of texts) groups.set(text, [...(groups.get(text) ?? []), nameOf(crate)])
}

fs.mkdirSync(licenses, { recursive: true })
const line = '='.repeat(80)
fs.writeFileSync(
  path.join(licenses, 'rust-crates.txt'),
  [...groups].map(([text, names]) => `${line}\n${names.join(', ')}\n${line}\n\n${text}\n`).join('\n\n'),
)
fs.copyFileSync(path.join(repoRoot, 'packages/godot-js-runtime/licenses/godot-cpp-MIT.md'), path.join(licenses, 'godot-cpp-MIT.md'))
const rustc = pinnedRustc(path.join(root, 'native')).RUSTC ?? 'rustc'
const sysroot = execFileSync(rustc, ['--print', 'sysroot'], { cwd: root, encoding: 'utf8' }).trim()
fs.copyFileSync(path.join(sysroot, 'share/doc/rust/COPYRIGHT-library.html'), path.join(licenses, 'rust-standard-library.html'))
const [, rust] = /channel = "([^"]+)"/.exec(fs.readFileSync(path.join(root, 'rust-toolchain.toml'), 'utf8'))

const rows = crates.filter((one) => shipped.has(nameOf(one))).map((crate) => {
  const used = PREFERRED.find((license) => new RegExp(`(^|[ (/])${license}($|[ )/])`).test(crate.license))
  const license = / AND /.test(crate.license) ? crate.license : /OR|\//.test(crate.license) ? `${used}, chosen from "${crate.license}"` : crate.license
  return `| [${crate.name}](${crate.repository ?? `https://crates.io/crates/${crate.name}`}) | ${crate.version} | ${license} |`
})
const changes = PATCHED_CRATES.map(({ name, version, patch, reason }) => `- ${name} ${version}: ${reason} (\`${patch}\`)`)
const rest = crates.filter((one) => !shipped.has(nameOf(one))).map(nameOf)
fs.writeFileSync(
  path.join(addon, 'THIRD_PARTY_NOTICES.md'),
  `# Third-party notices

The libraries in \`bin/\` are part of Vue Godot (https://github.com/portwatcher/vue-godot, MIT) and contain this software. The texts
for the crates are in \`licenses/rust-crates.txt\`. \`packages/webrtc/scripts/notices.mjs\` writes this file.

| Software | Version | License |
|---|---|---|
| [Rust standard library](https://www.rust-lang.org) and its dependencies | ${rust} | MIT OR Apache-2.0, and others: \`licenses/rust-standard-library.html\` |
| [godot-cpp](https://github.com/godotengine/godot-cpp) | The revision in \`packages/godot-js-runtime/native/deps.lock.json\` | MIT: \`licenses/godot-cpp-MIT.md\` |
${rows.join('\n')}

Changed for these libraries, with the patches in \`packages/webrtc/native/patches\`:

${changes.join('\n')}

Some of these crates only help to compile the others. \`Cargo.lock\` also names crates that are not in the libraries, because
they belong to the tests, to the build or to other platforms:

${rest.join(', ')}.
`,
)
console.log(`${rows.length} crates, ${groups.size} texts, ${rest.length} not shipped`)
