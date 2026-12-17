// The file-backed secure storage on a real temporary directory (Node's fs in
// place of Godot's FileAccess, so modes and rename are the system's own).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { installManualScheduler, installNative, resetAll } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const device = await import('@vue-godot/device')

const unix = process.platform !== 'win32'
const modeOf = (target) => fs.statSync(target).mode & 0o777

function nodeFileSystem(overrides = {}) {
  const log = []
  const base = {
    readText: (target) => {
      try {
        return fs.readFileSync(target, 'utf8')
      } catch {
        return null
      }
    },
    writeText: (target, text, mode) => {
      log.push(['write', path.basename(target)])
      try {
        const fd = fs.openSync(target, 'w', mode)
        fs.fchmodSync(fd, mode) // before any data, whatever the umask
        fs.writeSync(fd, text)
        fs.closeSync(fd)
        return true
      } catch {
        return false
      }
    },
    mode: (target) => {
      try {
        return fs.statSync(target).mode & 0o777
      } catch {
        return null
      }
    },
    setMode: (target, mode) => {
      try {
        fs.chmodSync(target, mode)
        return true
      } catch {
        return false
      }
    },
    exists: (target) => fs.existsSync(target) && fs.statSync(target).isFile(),
    directoryExists: (target) => fs.existsSync(target) && fs.statSync(target).isDirectory(),
    makeDirectory: (target) => {
      try {
        fs.mkdirSync(target, { recursive: true })
        return true
      } catch {
        return false
      }
    },
    rename: (from, to) => {
      log.push(['rename', path.basename(from), path.basename(to)])
      try {
        fs.renameSync(from, to)
        return true
      } catch {
        return false
      }
    },
    remove: (target) => {
      try {
        fs.rmSync(target)
        return true
      } catch {
        return false
      }
    },
  }
  return { fileSystem: { ...base, ...overrides }, log }
}

function setup(overrides = {}, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-secure-file-'))
  const directory = path.join(root, 'secure')
  const { fileSystem, log } = nodeFileSystem(overrides)
  const adapter = desktop.createFileSecureStorageAdapter('App', { directory, fileSystem, ...options })
  const file = path.join(directory, 'App.json')
  return { root, directory, file, adapter, fileSystem, log, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('a write makes the directory 0700 and the file 0600, through a temporary file and a rename', async () => {
  const { directory, file, adapter, log, cleanup } = setup()
  try {
    assert.equal(await adapter.getItem('token'), null, 'nothing yet, and a read makes nothing')
    assert.equal(fs.existsSync(directory), false)
    await adapter.setItem('token', 's3cret')
    await adapter.setItem('refresh', 'r3fresh')
    if (unix) {
      assert.equal(modeOf(directory), 0o700)
      assert.equal(modeOf(file), 0o600)
    }
    assert.deepEqual(log.slice(0, 2), [
      ['write', 'App.json.tmp'],
      ['rename', 'App.json.tmp', 'App.json'],
    ])
    assert.equal(fs.existsSync(`${file}.tmp`), false, 'no temporary file left')
    assert.equal(await adapter.getItem('token'), 's3cret')
    assert.equal(await adapter.getItem('refresh'), 'r3fresh')
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, items: { token: 's3cret', refresh: 'r3fresh' } })
  } finally {
    cleanup()
  }
})

test('a wider directory or file mode is narrowed again at the next read (repair)', { skip: !unix }, async () => {
  const { directory, file, adapter, cleanup } = setup()
  try {
    await adapter.setItem('token', 's3cret')
    fs.chmodSync(directory, 0o755)
    fs.chmodSync(file, 0o644)
    assert.equal(await adapter.getItem('token'), 's3cret')
    assert.equal(modeOf(directory), 0o700)
    assert.equal(modeOf(file), 0o600)
  } finally {
    cleanup()
  }
})

test('with refuse a wider mode fails the request, changes nothing and shows no value', { skip: !unix }, async () => {
  const { directory, file, cleanup, fileSystem } = setup()
  try {
    const repairing = desktop.createFileSecureStorageAdapter('App', { directory, fileSystem })
    await repairing.setItem('token', 's3cret')
    fs.chmodSync(file, 0o644)
    const refusing = desktop.createFileSecureStorageAdapter('App', { directory, fileSystem, widePermissions: 'refuse' })
    for (const attempt of [() => refusing.getItem('token'), () => refusing.setItem('token', 'n3w-secret'), () => refusing.removeItem('token')]) {
      await assert.rejects(attempt(), (error) => {
        assert.ok(desktop.isSecureStorageError(error))
        assert.equal(error.reason, 'insecure-permissions')
        assert.doesNotMatch(error.message, /s3cret|n3w-secret/)
        return true
      })
    }
    assert.equal(modeOf(file), 0o644, 'left as it was')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).items.token, 's3cret', 'not written')
  } finally {
    cleanup()
  }
})

test('a mode that cannot be narrowed is refused', { skip: !unix }, async () => {
  const { file, adapter, fileSystem, directory, cleanup } = setup()
  try {
    await adapter.setItem('token', 's3cret')
    fs.chmodSync(file, 0o640)
    const stuck = desktop.createFileSecureStorageAdapter('App', { directory, fileSystem: { ...fileSystem, setMode: () => false } })
    await assert.rejects(stuck.getItem('token'), (error) => error.reason === 'insecure-permissions' && !error.message.includes('s3cret'))
  } finally {
    cleanup()
  }
})

test('a failed replace keeps the old file and leaves no temporary file', async () => {
  let failRename = false
  const { file, adapter, cleanup } = setup({
    rename: (from, to) => {
      if (failRename) return false
      fs.renameSync(from, to)
      return true
    },
  })
  try {
    await adapter.setItem('token', 'old-value')
    failRename = true
    await assert.rejects(adapter.setItem('token', 'new-value'), (error) => {
      assert.equal(error.reason, 'failed')
      assert.doesNotMatch(error.message, /old-value|new-value/)
      return true
    })
    assert.equal(fs.existsSync(`${file}.tmp`), false)
    failRename = false
    assert.equal(await adapter.getItem('token'), 'old-value')
  } finally {
    cleanup()
  }
})

test('delete removes the key; deleting the last key removes the file', async () => {
  const { file, adapter, cleanup } = setup()
  try {
    await adapter.setItem('a', '1')
    await adapter.setItem('b', '2')
    await adapter.removeItem('a')
    assert.equal(await adapter.getItem('a'), null)
    assert.equal(await adapter.getItem('b'), '2')
    await adapter.removeItem('missing') // nothing to do
    await adapter.removeItem('b')
    assert.equal(fs.existsSync(file), false)
    assert.equal(await adapter.getItem('b'), null)
  } finally {
    cleanup()
  }
})

test('a damaged file reads as not found, and the next write replaces it', async () => {
  const { directory, file, adapter, cleanup } = setup()
  try {
    fs.mkdirSync(directory, { mode: 0o700 })
    for (const damaged of ['{"items": {"token": "abc"', '[1,2]', '{"items": 5}', '{"items": {"token": 7}}', '', '\u0000\u0001']) {
      fs.writeFileSync(file, damaged, { mode: 0o600 })
      assert.equal(await adapter.getItem('token'), null, `damaged: ${JSON.stringify(damaged)}`)
    }
    await adapter.setItem('token', 'fresh')
    assert.equal(await adapter.getItem('token'), 'fresh')
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, items: { token: 'fresh' } })
  } finally {
    cleanup()
  }
})

test('without Unix modes (Windows) the profile access list is the protection: no check', async () => {
  const { adapter, cleanup } = setup({ mode: () => null, setMode: () => true })
  try {
    await adapter.setItem('token', 's3cret')
    assert.equal(await adapter.getItem('token'), 's3cret')
  } finally {
    cleanup()
  }
})

test('installDesktop with the file backend never calls the Keychain', async () => {
  resetAll()
  installManualScheduler()
  const native = installNative()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vgd-secure-file-'))
  const { fileSystem } = nodeFileSystem()
  const installation = desktop.installDesktop({
    secureStorageService: 'App',
    secureStorageBackend: 'file',
    secureStorageFile: { directory: root, fileSystem },
  })
  try {
    await device.setSecureItem('token', 's3cret')
    assert.equal(await device.getSecureItem('token'), 's3cret')
    await device.removeSecureItem('token')
    for (const method of ['keychain_get_async', 'keychain_set_async', 'keychain_delete_async']) {
      assert.equal(native.called(method).length, 0, `${method} was not called`)
    }
  } finally {
    installation.uninstall()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('service names become plain file names', () => {
  assert.equal(desktop.secureStorageFileName('com.example.App'), 'com.example.App.json')
  assert.equal(desktop.secureStorageFileName('../../etc/passwd'), '__.._etc_passwd.json') // no '/', no leading dot
  assert.equal(desktop.secureStorageFileName('My App/1'), 'My_App_1.json')
  assert.equal(desktop.secureStorageFileName(''), 'secure-storage.json')
})
