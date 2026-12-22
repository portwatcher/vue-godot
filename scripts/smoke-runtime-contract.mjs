import fs from 'node:fs'
import path from 'node:path'
import {
  bytecodeSuffix,
  compileBytecode,
} from '../packages/runtime-tscn/dist/bytecode.js'
import {
  buildRuntimeContractFixture,
  runtimeContractFixtureDir,
  verifyRuntimeContractBundle,
} from './runtime-contract-fixture.mjs'
import {
  assertNoGodotScriptLoadErrors,
  assertOfficialGodotExecutable,
  godotCommandArguments,
  installBuiltRuntime,
  resolveGodotCommand,
  runAsync,
} from './smoke-utils.mjs'

const args = new Set(process.argv.slice(2))
const expectMissingRuntime = args.has('--expect-missing-runtime')
const unknownArgs = [...args].filter(
  (argument) => argument !== '--expect-missing-runtime',
)

if (unknownArgs.length > 0) {
  console.error(`Unknown option(s): ${unknownArgs.join(', ')}`)
  process.exit(1)
}

const PASS_MARKER = '[godot-js-runtime-contract] PASS'
const EXIT_MARKER = '[godot-js-runtime-contract] EXIT'

function printResult(result) {
  if (result.stdout) {
    process.stdout.write(result.stdout)
  }
  if (result.stderr) {
    process.stderr.write(result.stderr)
  }
}

function combinedOutput(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
}

async function runSuccessSmoke(godot, files) {
  const importResult = await runAsync(
    godot,
    godotCommandArguments([
      '--headless',
      '--path',
      runtimeContractFixtureDir,
      '--import',
      '--quit',
    ]),
    { timeout: 60_000 },
  )
  printResult(importResult)
  assertNoGodotScriptLoadErrors(
    combinedOutput(importResult),
    'runtime contract import',
  )

  await runContract(godot, 0)

  const scripts = files
    .filter((file) => file.endsWith('.js'))
    .map((file) => path.join(runtimeContractFixtureDir, 'dist', file))
  compileBytecode(scripts, { godot, project: runtimeContractFixtureDir })
  await runContract(godot, scripts.length)

  for (const script of scripts) {
    const file = script + bytecodeSuffix
    const contents = fs.readFileSync(file)
    const version = contents.indexOf('engine quickjs-ng ')
    contents.write('X', version + 'engine quickjs-ng '.length)
    fs.writeFileSync(file, contents)
  }
  const output = await runContract(godot, 0)
  if (!output.includes('made with another JavaScript engine version')) {
    throw new Error('Bytecode of another engine version gave no warning')
  }
}

async function runContract(godot, bytecodeModules) {
  const result = await runAsync(
    godot,
    ['--headless', '--path', runtimeContractFixtureDir, '--quit-after', '600'],
    {
      env: {
        ...process.env,
        GODOT_JS_RUNTIME_CONTRACT: 'phase-0-baseline',
      },
      timeout: 30_000,
    },
  )
  printResult(result)

  const output = combinedOutput(result)
  assertNoGodotScriptLoadErrors(output, 'runtime contract smoke')
  for (const marker of [
    PASS_MARKER,
    `${EXIT_MARKER} bytecode=${bytecodeModules}`,
  ]) {
    if (!output.includes(marker)) {
      throw new Error(`Runtime contract smoke did not print marker: ${marker}`)
    }
  }
  return output
}

async function runMissingRuntimeSmoke(godot, contract) {
  const result = await runAsync(
    godot,
    ['--headless', '--path', runtimeContractFixtureDir, '--quit-after', '60'],
    { allowFailure: true, timeout: 15_000 },
  )
  printResult(result)

  const output = combinedOutput(result)
  if (output.includes(PASS_MARKER)) {
    throw new Error('Missing-runtime control unexpectedly executed JavaScript')
  }
  if (
    !contract.missingRuntimePatterns.some((pattern) => output.includes(pattern))
  ) {
    throw new Error(
      [
        'Missing-runtime control failed for an unrecognized reason.',
        `Expected one of: ${contract.missingRuntimePatterns.join(', ')}`,
      ].join('\n'),
    )
  }

  console.log('[runtime-contract] missing-runtime failure verified')
}

try {
  buildRuntimeContractFixture()
  const { contract, files } = verifyRuntimeContractBundle()
  const godot = resolveGodotCommand()

  if (!godot) {
    if (expectMissingRuntime) {
      throw new Error(
        'The missing-runtime control requires GODOT_BIN or a stock Godot executable.',
      )
    }
    console.log(
      '[runtime-contract] skipped runtime launch: set GODOT_BIN to a Godot executable',
    )
    process.exit(0)
  }

  if (expectMissingRuntime) {
    await runMissingRuntimeSmoke(godot, contract)
  } else {
    assertOfficialGodotExecutable(godot)
    installBuiltRuntime(runtimeContractFixtureDir)
    await runSuccessSmoke(godot, files)
    console.log('[runtime-contract] runtime contract passed')
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
