import path from 'node:path'
import {
  compareVersions,
  formatCommandFailure,
  isTrustedPublishingEnvironment,
  npmCommand,
  parseNpmJson,
  readJson,
  readRegistryVersion,
  releasePackageConfigsInPublishOrder,
  repoRoot,
  run,
  splitNewPackages,
  waitForRegistryVersions,
} from './release-utils.mjs'
import { trustCommand, untrustedPackages } from './utils/trusted-publishing.mjs'

const packageConfigs = releasePackageConfigsInPublishOrder()

function usage() {
  console.log(`Usage: npm run release:publish -- [options]

Dry-run is the default and never publishes:
  npm run release:publish

Real publishing is only supported in the GitHub Actions trusted-publishing
environment and requires an explicit confirmation flag:
  npm run release:publish -- --yes

A package that is not on npm yet is left out: npm lets a workflow publish only
a package that exists. Before the first publish the script asks npm whether it
lets this workflow publish every package, and stops when it refuses one.

Options:
  --yes              Perform real npm publish commands.
  --trial            Everything that --yes does up to the publish, which stays a
                     dry-run. Only in the GitHub Actions environment, too.
  --tag <tag>        npm dist-tag to publish with. Default: latest.
  --skip-preflight   Skip the real-publish preflight gate.
  --skip-public-smoke
                     Skip post-publish public CLI smoke.
  --help             Show this help.
`)
}

function parseArgs(argv) {
  const options = {
    yes: false,
    trial: false,
    tag: 'latest',
    skipPreflight: false,
    skipPublicSmoke: false,
  }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]

    if (arg === '--help' || arg === '-h') {
      usage()
      process.exit(0)
    }

    if (arg === '--yes') {
      options.yes = true
      continue
    }

    if (arg === '--trial') {
      options.trial = true
      continue
    }

    if (arg === '--skip-preflight') {
      options.skipPreflight = true
      continue
    }

    if (arg === '--skip-public-smoke') {
      options.skipPublicSmoke = true
      continue
    }

    if (arg === '--tag') {
      const value = argv[++index]
      if (!value) {
        throw new Error('--tag requires a value')
      }
      options.tag = value
      continue
    }

    if (arg.startsWith('--tag=')) {
      options.tag = arg.slice('--tag='.length)
      continue
    }

    throw new Error(`Unknown option: ${arg}`)
  }

  if (options.yes && options.trial) {
    throw new Error('--yes and --trial exclude each other')
  }
  return options
}

function runRequired(command, commandArgs, options = {}) {
  const result = run(command, commandArgs, options)
  if (result.status !== 0) {
    throw new Error(formatCommandFailure(command, commandArgs, result))
  }
  return result
}

function assertCleanWorktree() {
  const result = run('git', ['status', '--porcelain'])
  if (result.status !== 0) {
    throw new Error(`Unable to read git status\n${result.stderr}`)
  }
  if (result.stdout.trim()) {
    throw new Error(
      [
        'Refusing to publish from a dirty working tree.',
        result.stdout.trim(),
      ].join('\n'),
    )
  }
}

function assertTrustedPublishingEnvironment() {
  if (isTrustedPublishingEnvironment()) {
    console.log(
      '[release-publish] GitHub Actions trusted publishing environment detected; npm publish will authenticate with OIDC',
    )
    return
  }

  throw new Error(
    [
      'Refusing to publish outside the GitHub Actions trusted-publishing environment.',
      'Push a v* tag or run the Publish workflow instead.',
    ].join('\n'),
  )
}

function packageCandidates() {
  const candidates = []

  for (const config of packageConfigs) {
    const pkg = readJson(path.join(config.dir, 'package.json'))
    const registryVersion = readRegistryVersion(config.name)

    if (!registryVersion) {
      console.log(
        `[release-publish] ${config.name}@${pkg.version} is not published yet`,
      )
      candidates.push({ ...config, version: pkg.version, dependencies: pkg.dependencies, isNew: true })
      continue
    }

    const comparison = compareVersions(pkg.version, registryVersion)
    if (comparison < 0) {
      throw new Error(
        `${config.name}: local version ${pkg.version} is older than registry ${registryVersion}`,
      )
    }

    if (comparison > 0) {
      console.log(
        `[release-publish] ${config.name}@${pkg.version} is newer than registry ${registryVersion}`,
      )
      candidates.push({ ...config, version: pkg.version, dependencies: pkg.dependencies, isNew: false })
      continue
    }

    console.log(
      `[release-publish] ${config.name}@${pkg.version} already matches the registry`,
    )
  }

  return candidates
}

/** Null, or what the owner of the packages has to do before this workflow can publish them. */
async function trustProblem(candidates) {
  const refused = await untrustedPackages(candidates.map(({ name }) => name))
  if (refused.length === 0) {
    console.log(`[release-publish] npm lets this workflow publish all ${candidates.length} packages`)
    return null
  }
  return [
    'npm does not let this workflow publish these packages, so nothing was published.',
    ...refused.map(({ name, status }) => `${name} (HTTP ${status}): its owner runs \`${trustCommand(name)}\``),
    'npm drops such a setting when the workflow publishes nothing within 2 days. See `npm trust list <package>`.',
  ].join('\n')
}

function publishPackage(candidate, options) {
  const args = ['publish', '--access', 'public', '--tag', options.tag]

  if (!options.yes) {
    args.push('--dry-run')
  }

  console.log(
    `[release-publish] ${options.yes ? 'publishing' : 'dry-run'} ${candidate.name}@${candidate.version}`,
  )

  runRequired(npmCommand, args, {
    cwd: path.join(repoRoot, candidate.dir),
    stdio: 'inherit',
  })
}

function runPreflight() {
  console.log('[release-publish] running release preflight')
  runRequired(npmCommand, ['run', 'release:preflight'], {
    stdio: 'inherit',
  })
}

// One version as the registry serves it now (not from the local npm cache).
function isOnRegistry(name, version) {
  const result = run(npmCommand, ['view', `${name}@${version}`, 'version', '--json', '--prefer-online'])
  if (result.status !== 0) return false
  try {
    return parseNpmJson(result.stdout, `${name}@${version} npm view`) === version
  } catch {
    return false
  }
}

function waitForPublishedVersions(candidates) {
  console.log('[release-publish] waiting until npm serves the published versions')
  const { waitedMs } = waitForRegistryVersions(
    candidates.map(({ name, version }) => ({ name, version })),
    {
      isPublished: isOnRegistry,
      log: (message) => console.log(`[release-publish] ${message}`),
    },
  )
  console.log(`[release-publish] all published versions are on npm after ${Math.round(waitedMs / 1000)} s`)
}

function runPublicSmoke(cliVersion) {
  console.log('[release-publish] running public CLI smoke')
  runRequired(npmCommand, ['run', 'smoke:public-cli'], {
    env: {
      ...process.env,
      npm_config_prefer_online: 'true',
      VUE_GODOT_PUBLIC_CLI_SPEC: `vue-godot@${cliVersion}`,
    },
    stdio: 'inherit',
  })
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const dryRun = !options.yes
  const inWorkflow = options.yes || options.trial

  if (dryRun) {
    console.log('[release-publish] dry-run mode; pass --yes to publish')
  }
  if (inWorkflow) {
    assertTrustedPublishingEnvironment()
    assertCleanWorktree()
  }

  const all = packageCandidates()
  const { publishable, newPackages } = splitNewPackages(all)
  if (newPackages.length > 0) {
    const message = `Not on npm yet, so the Publish workflow leaves them out: ${newPackages.map(({ name }) => name).join(', ')}. Their owner makes them by hand first.`
    console.log(inWorkflow ? `::warning::${message}` : `[release-publish] ${message}`)
  }
  // A dry-run also shows what the new packages would contain.
  const candidates = dryRun ? all : publishable
  if (candidates.length === 0) {
    console.log('[release-publish] nothing to publish')
    return
  }

  let problem = null
  if (inWorkflow) {
    // Before the first publish: a refusal later would leave half of the packages published.
    problem = await trustProblem(publishable)
    if (problem && options.yes) throw new Error(problem)
    if (!options.skipPreflight) runPreflight()
  }

  for (const candidate of candidates) {
    publishPackage(candidate, options)
  }

  if (problem) throw new Error(problem)

  if (dryRun) {
    console.log(
      '[release-publish] dry-run passed; push a v* tag or run the Publish workflow to publish',
    )
    return
  }

  if (!options.skipPublicSmoke) {
    // The smoke installs the new versions: npm serves them a few minutes after the publish.
    waitForPublishedVersions(candidates)
    const cliAlias = readJson('packages/vue-godot/package.json')
    runPublicSmoke(cliAlias.version)
  }

  console.log('[release-publish] publish flow complete')
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
