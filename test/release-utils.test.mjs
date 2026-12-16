import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareVersions,
  waitForRegistryVersions,
  isFullCommitSha,
  normalizeCommitSha,
  runtimeReleaseManifestErrors,
  shellQuote,
} from '../scripts/release-utils.mjs'
import {
  defaultReleaseBaseUrl,
  releaseTargets,
  universalReleaseArchiveName,
} from '../packages/godot-js-runtime/scripts/platform-matrix.mjs'

const commit = '0123456789abcdef0123456789abcdef01234567'

test('normalizeCommitSha accepts optional and full SHA values', () => {
  assert.equal(isFullCommitSha(commit), true)
  assert.equal(isFullCommitSha(commit.toUpperCase()), true)
  assert.equal(isFullCommitSha(` ${commit} `), false)
  assert.equal(isFullCommitSha(commit.slice(0, 12)), false)
  assert.equal(normalizeCommitSha(null), null)
  assert.equal(normalizeCommitSha(` ${commit} `), commit)
  assert.equal(normalizeCommitSha(commit.toUpperCase()), commit.toUpperCase())
})

test('normalizeCommitSha rejects branch names, short SHAs, and blank values', () => {
  assert.throws(
    () => normalizeCommitSha('release-candidate'),
    /--commit must be a full 40-character git commit SHA/,
  )
  assert.throws(
    () => normalizeCommitSha(commit.slice(0, 12), '--expected-commit'),
    /--expected-commit must be a full 40-character git commit SHA/,
  )
  assert.throws(
    () => normalizeCommitSha('   ', '--expected-commit'),
    /--expected-commit requires a value/,
  )
})

test('shellQuote leaves safe tokens readable and quotes shell-sensitive values', () => {
  assert.equal(shellQuote('develop'), 'develop')
  assert.equal(shellQuote('release/candidate-1'), 'release/candidate-1')
  assert.equal(shellQuote('release candidate'), "'release candidate'")
  assert.equal(shellQuote("release'candidate"), "'release'\\''candidate'")
  assert.equal(shellQuote('release;candidate'), "'release;candidate'")
})

test('godot-js-runtime release manifest validator requires the complete pinned matrix', () => {
  const version = '0.0.1'
  const baseUrl = defaultReleaseBaseUrl(version)
  const name = universalReleaseArchiveName(version)
  const archives = [
    {
      name,
      platform: 'universal',
      url: `${baseUrl}/${name}`,
      size: 123,
      sha256: 'a'.repeat(64),
      targets: releaseTargets.map((target) => target.id).sort(),
    },
  ]
  const artifacts = releaseTargets.flatMap((target) => {
    const count =
      target.platform === 'ios' ? 3 : target.platform === 'macos' ? 2 : 1
    const archive = archives[0]
    return Array.from({ length: count }, (_, index) => ({
      name: `${target.artifactPath}/payload-${String(index)}`,
      target: target.id,
      size: 456,
      sha256: 'b'.repeat(64),
      archive: archive.name,
      url: archive.url,
    }))
  })
  const manifest = {
    schemaVersion: 2,
    runtimeName: 'godot-js-runtime',
    packageName: 'godot-js-runtime',
    version,
    gitCommit: commit,
    godotMinimum: '4.4',
    dependencies: [
      {
        name: 'QuickJS-ng',
        repository: 'https://github.com/quickjs-ng/quickjs',
        commit,
        license: 'MIT',
      },
      {
        name: 'godot-cpp',
        repository: 'https://github.com/godotengine/godot-cpp',
        commit,
        license: 'MIT',
      },
    ],
    archives,
    artifacts,
  }

  assert.deepEqual(runtimeReleaseManifestErrors(manifest, version), [])
  assert.match(
    runtimeReleaseManifestErrors(
      { ...manifest, archives: archives.slice(1) },
      version,
    ).join('\n'),
    /one universal ZIP/,
  )
})

test('compareVersions follows semver precedence, prereleases below their release', () => {
  // npm's latest of a new package can be a placeholder prerelease: the real
  // release must count as newer, or release:publish skips it.
  assert.equal(compareVersions('0.0.1', '0.0.1-placeholder.0'), 1)
  assert.equal(compareVersions('0.0.1-placeholder.0', '0.0.1'), -1)
  assert.equal(compareVersions('0.0.1', '0.0.0-stage'), 1)
  assert.equal(compareVersions('0.0.0-stage', '0.0.1-placeholder.0'), -1)
  assert.equal(compareVersions('0.0.5', '0.0.4'), 1)
  assert.equal(compareVersions('0.0.4', '0.0.5'), -1)
  assert.equal(compareVersions('0.0.2', '0.0.2'), 0)
  assert.equal(compareVersions('0.1.0', '0.0.9'), 1)
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1)
  assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-beta'), -1)
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1)
  assert.equal(compareVersions('1.0.0-rc-1', '1.0.0-rc-1'), 0)
  assert.equal(compareVersions('1.0.0+build.5', '1.0.0+build.9'), 0)
})

function fakeClock() {
  let time = 0
  return { now: () => time, sleep: (ms) => { time += ms }, elapsed: () => time }
}

test('waitForRegistryVersions waits until npm serves every published version', () => {
  const clock = fakeClock()
  const visibleAt = { '@vue-godot/desktop@0.0.1': 90_000, '@vue-godot/cli@0.0.5': 30_000, 'vue-godot@0.0.5': 0 }
  const asked = []
  const result = waitForRegistryVersions(
    [
      { name: '@vue-godot/desktop', version: '0.0.1' },
      { name: '@vue-godot/cli', version: '0.0.5' },
      { name: 'vue-godot', version: '0.0.5' },
    ],
    {
      isPublished: (name, version) => {
        asked.push(`${name}@${version}`)
        return clock.now() >= visibleAt[`${name}@${version}`]
      },
      intervalMs: 15_000,
      timeoutMs: 600_000,
      now: clock.now,
      sleep: clock.sleep,
    },
  )
  assert.equal(result.waitedMs, 90_000)
  // A version that showed up is not asked for again.
  assert.equal(asked.filter((entry) => entry === 'vue-godot@0.0.5').length, 1)
  assert.equal(asked.filter((entry) => entry === '@vue-godot/cli@0.0.5').length, 3)
})

test('waitForRegistryVersions gives up after the limit and names what is missing', () => {
  const clock = fakeClock()
  assert.throws(
    () =>
      waitForRegistryVersions(
        [
          { name: '@vue-godot/desktop', version: '0.0.1' },
          { name: 'vue-godot', version: '0.0.5' },
        ],
        {
          isPublished: (name) => name === 'vue-godot',
          intervalMs: 15_000,
          timeoutMs: 60_000,
          now: clock.now,
          sleep: clock.sleep,
        },
      ),
    /Still not on the npm registry after 60 s: @vue-godot\/desktop@0\.0\.1$/,
  )
  assert.equal(clock.elapsed(), 60_000, 'the last sleep is cut to the limit')
})

test('waitForRegistryVersions returns at once when everything is already there', () => {
  const clock = fakeClock()
  const result = waitForRegistryVersions([{ name: 'vue-godot', version: '0.0.5' }], {
    isPublished: () => true,
    now: clock.now,
    sleep: () => assert.fail('no wait needed'),
  })
  assert.equal(result.waitedMs, 0)
})
