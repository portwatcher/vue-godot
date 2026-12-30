import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import {
  compareVersions,
  dependencyRangeErrors,
  waitForRegistryVersions,
  isFullCommitSha,
  normalizeCommitSha,
  readRegistryVersion,
  releasePackageConfigsInPublishOrder,
  runtimeReleaseManifestErrors,
  shellQuote,
  splitNewPackages,
} from '../scripts/release-utils.mjs'
import { untrustedPackages } from '../scripts/utils/trusted-publishing.mjs'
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
    godotMinimum: '4.8',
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

function releaseManifests() {
  return releasePackageConfigsInPublishOrder().map(({ dir }) => JSON.parse(fs.readFileSync(`${dir}/package.json`, 'utf-8')))
}

test('every public package is released, after the packages that it needs', () => {
  const released = releaseManifests()
  const publicNames = fs
    .readdirSync('packages')
    .filter((name) => fs.existsSync(`packages/${name}/package.json`))
    .map((name) => JSON.parse(fs.readFileSync(`packages/${name}/package.json`, 'utf-8')))
    .filter((manifest) => !manifest.private)
    .map((manifest) => manifest.name)
  const order = released.map((manifest) => manifest.name)
  assert.deepEqual([...order].sort(), publicNames.sort())
  for (const { name, dependencies = {} } of released) {
    for (const needed of order.filter((other) => other in dependencies)) {
      assert.ok(order.indexOf(needed) < order.indexOf(name), `${needed} must come before ${name}`)
    }
  }
})

test('release packages need the exact versions of each other', () => {
  assert.deepEqual(dependencyRangeErrors(releaseManifests()), [])
  assert.deepEqual(
    dependencyRangeErrors([
      { name: 'a', version: '0.0.2' },
      { name: 'b', version: '0.0.1', dependencies: { a: '^0.0.1', other: '^9.0.0' } },
    ]),
    ['b dependency a: expected ^0.0.2, found ^0.0.1'],
  )
})

test('new packages wait for their owner, and nothing that needs them is published', () => {
  const css = { name: 'css', isNew: false }
  const dom = { name: 'dom', isNew: true, dependencies: { css: '^0.0.2' } }
  assert.deepEqual(splitNewPackages([css, dom]), { publishable: [css], newPackages: [dom] })
  assert.throws(
    () => splitNewPackages([{ ...css, isNew: true }, { ...dom, isNew: false }]),
    /dom needs css, which is not on npm yet/,
  )
})

test('a package with only a placeholder on npm is older than its first release', () => {
  const answer = (status, stdout, stderr = '') => readRegistryVersion('@vue-godot/dom', () => ({ status, stdout, stderr }))

  assert.equal(answer(0, '"0.0.7"\n'), '0.0.7')
  assert.equal(answer(1, '', 'npm error code E404'), null)
  assert.throws(() => answer(1, '', 'npm error network'), /Unable to read registry version/)
  // npm 11 answers with nothing when no version has the tag `latest`.
  assert.equal(compareVersions('0.0.1', answer(0, '')), 1)
})

test('npm is asked for each package whether it trusts the workflow, and no token is kept', async () => {
  const env = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://github.test/token?version=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request' }
  const statuses = { '@vue-godot%2fcss': 404, 'vue-godot': 201 }
  const asked = []
  const answer = (status, value) => new Response(JSON.stringify(value), { status })
  const request = async (url, { method = 'GET', headers }) => {
    asked.push(`${method} ${url} ${headers.Authorization}`)
    if (String(url).startsWith('https://github.test/')) return answer(200, { value: 'identity' })
    return answer(statuses[String(url).split('/package/')[1]], { token: 'secret' })
  }
  assert.deepEqual(await untrustedPackages(['@vue-godot/css', 'vue-godot'], { request, env }), [
    { name: '@vue-godot/css', status: 404 },
  ])
  const exchange = 'POST https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/'
  assert.deepEqual(asked, [
    'GET https://github.test/token?version=1&audience=npm%3Aregistry.npmjs.org Bearer request',
    `${exchange}@vue-godot%2fcss Bearer identity`,
    `${exchange}vue-godot Bearer identity`,
  ])
  statuses['vue-godot'] = 503
  await assert.rejects(untrustedPackages(['vue-godot'], { request, env }), /could not say whether vue-godot trusts/)
})
