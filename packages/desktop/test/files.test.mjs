import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const { dialogFilters, safeFileName } = await import('../dist/platform/files.js')
const { parseAccept, typeOfFileName } = await import('../dist/platform/file-types.js')
const { deviceCapabilities } = await import('@vue-godot/device')
const { pickFiles, saveFile } = await import('@vue-godot/device/files')

const NONE = -1
const task = () => new Promise((done) => setTimeout(done))

let clock
function setup({ platform = 'macos', files = {} } = {}) {
  resetAll()
  clock = installManualScheduler()
  state().display.features.add(godot.DisplayServer.Feature.FEATURE_NATIVE_DIALOG_FILE)
  state().features = new Set([platform])
  Object.assign(state().files, files)
  return desktop.createDesktopFilesAdapter()
}
/** The dialogs that opened so far. */
const dialogs = () =>
  (state().display.dialogs ?? []).map(([title, folder, name, hidden, mode, filters, callback, window]) => ({ title, folder, name, hidden, mode, filters, window, answer: (...paths) => callback.call(paths.length > 0, paths, 0) }))

test('accept: endings, types and wildcards', () => {
  assert.equal(parseAccept('').endings, null)
  assert.deepEqual(parseAccept('.vrm').endings, ['vrm'])
  assert.deepEqual(parseAccept(' .JPG , application/pdf').endings, ['jpg', 'jpeg', 'jfif', 'pjpeg', 'pjp', 'pdf'])
  assert.deepEqual(parseAccept('image/png,.png').endings, ['png'])
  assert.ok(['png', 'webp', 'heic', 'svg'].every((ending) => parseAccept('image/*').endings.includes(ending)))
  assert.ok(!parseAccept('image/*').endings.includes('mp4'))
  // The dialog shows all files when it cannot tell what the app wants.
  for (const accept of ['*/*', 'constructor', 'application/x-own', '.png,application/x-own']) assert.equal(parseAccept(accept).endings, null, accept)

  const matches = (accept, name) => parseAccept(accept).matches(name)
  assert.deepEqual(['a.png', 'A.PNG', 'a.jpg', 'png', 'a.b'].map((name) => matches('.png', name)), [true, true, false, false, false])
  assert.deepEqual([matches('.jpg', 'a.jpeg'), matches('image/jpg', 'a.jpeg'), matches('image/*', 'a.svg'), matches('image/*', 'a.mp4')], [true, true, true, false])
  assert.deepEqual([matches('*/*', 'a'), matches('', 'a'), matches('.tar.gz', 'a.tar.gz'), matches('text/plain', 'a')], [true, true, true, false])
  assert.deepEqual([matches('application/x-own', 'a.own'), matches('application/x-own', 'a.png')], [true, false], 'a type that nobody knows')
  assert.deepEqual(['a.JPEG', 'a.b.pdf', 'pdf', '.pdf', 'a.', 'a.own', 'constructor.constructor'].map(typeOfFileName), ['image/jpeg', 'application/pdf', '', 'application/pdf', '', '', ''])
})

test('the filter of the dialog', () => {
  setup()
  assert.deepEqual(dialogFilters(null), [])
  assert.deepEqual(dialogFilters(['jpg', 'jpeg']), ['*.vuegodot-none,*.jpg,*.jpeg'])
  setup({ platform: 'windows' })
  assert.deepEqual(dialogFilters(['jpg', 'jpeg']), ['*.jpg,*.jpeg'])
})

test('pickFiles: one file, several files, none', async () => {
  const adapter = setup({ files: { '/home/a.png': 'abc', '/home/deep/b.own': 'de' } })
  const one = adapter.pickFiles({ accept: 'image/png' })
  await task()
  const [first] = dialogs()
  assert.deepEqual({ ...first, answer: undefined }, { title: 'Open', folder: '/home/Documents', name: '', hidden: false, mode: 0, filters: ['*.vuegodot-none,*.png'], window: 0, answer: undefined })
  first.answer('/home/a.png')
  assert.deepEqual(await one, [{ name: 'a.png', type: 'image/png', size: 3, lastModified: 1700000000000, path: '/home/a.png' }])

  const several = adapter.pickFiles({ multiple: true })
  await task()
  assert.deepEqual([dialogs()[1].mode, dialogs()[1].filters, dialogs()[1].folder], [1, [], '/home'], 'where the last one ended')
  dialogs()[1].answer('/home/a.png', '/home/deep/b.own')
  assert.deepEqual((await several).map(({ name, type }) => [name, type]), [['a.png', 'image/png'], ['b.own', '']])

  const none = adapter.pickFiles({})
  await task()
  dialogs()[2].answer()
  assert.deepEqual(await none, [])
})

test('pickFiles: one dialog at a time, also after one that failed', async () => {
  const adapter = setup({ files: { '/home/a.png': 'abc' } })
  const reason = (request) => request.then(() => null, (error) => error.reason)
  const answers = [{ accept: '.pdf' }, { maxBytes: 2 }, { maxBytes: 3 }, {}].map((options) => adapter.pickFiles(options))
  const [type, large, fits, gone] = answers.map(reason)
  for (const path of ['/home/a.png', '/home/a.png', '/home/a.png', '/home/gone.png']) {
    await task()
    dialogs().at(-1).answer(path)
  }
  assert.deepEqual([await type, await large, await fits, await gone, dialogs().length], ['wrong-type', 'too-large', null, 'unreadable', 4])
  state().display.dialogError = 2
  assert.equal(await reason(adapter.pickFiles({})), 'failed')
})

test('the dialog belongs to the window with the focus, or stands alone', async () => {
  const adapter = setup()
  const native = installNative()
  Object.assign(state().display, { windowIds: [7, 9], focusedWindow: 9 })
  const calls = () => ['activate_app', 'yield_focus'].map((name) => native.called(name).length)
  const ask = async () => {
    const answer = adapter.pickFiles({})
    await task()
    const { window } = dialogs().at(-1)
    const before = calls()
    dialogs().at(-1).answer()
    await answer
    return [window, before, calls()]
  }
  assert.deepEqual(await ask(), [9, [0, 0], [0, 0]])
  // A click on a window that takes no focus: another app is in front, and gets the focus back.
  state().display.focusedWindow = NONE
  assert.deepEqual(await ask(), [NONE, [1, 0], [1, 1]])
})

test('macOS: a dialog without an answer ends when its window goes away, and the next one opens', async () => {
  const adapter = setup({ files: { '/home/a.png': 'abc', '/home/deep/b.png': 'de' } })
  Object.assign(state().display, { windowIds: [7, 9], focusedWindow: 9 })
  const picked = adapter.pickFiles({})
  const saved = adapter.saveFile({ name: 'card.png', type: '', ask: true, path: '/home/a.png' })
  const next = adapter.pickFiles({})
  await task()
  clock.tick(5000)
  await task()
  assert.equal(dialogs().length, 1, 'it waits as long as the window is there')

  Object.assign(state().display, { windowIds: [7], focusedWindow: 7 })
  clock.tick(250)
  assert.deepEqual(await picked, [])
  await task()
  // AppKit can still answer for the old dialog. That changes nothing, also not where the next one starts.
  dialogs()[0].answer('/home/deep/b.png')
  Object.assign(state().display, { windowIds: [], focusedWindow: 0 })
  clock.tick(250)
  assert.deepEqual(await saved, { saved: false })
  await task()
  assert.deepEqual(dialogs().map(({ window, folder }) => [window, folder]), [[9, '/home/Documents'], [7, '/home/Downloads'], [0, '/home/Documents']])
  dialogs()[2].answer('/home/a.png')
  assert.equal((await next)[0].name, 'a.png')
  assert.equal(clock.timerCount(), 0)
})

test('a dialog that does not hang on a window outlives it', async () => {
  const pick = async (platform, more) => {
    const adapter = setup({ platform, files: { '/home/a.png': 'abc' } })
      Object.assign(state().display, { windowIds: [9], focusedWindow: 9, ...more })
    const picked = adapter.pickFiles({})
    await task()
    Object.assign(state().display, { windowIds: [], focusedWindow: 0 })
    clock.tick(5000)
    await task()
    dialogs()[0].answer('/home/a.png')
    return [dialogs()[0].window, (await picked).length]
  }
  assert.deepEqual(await pick('windows'), [9, 1])
  assert.deepEqual(await pick('linux'), [9, 1])
  // A popup closes as soon as the dialog has the focus.
  assert.deepEqual(await pick('macos', { popups: [9] }), [NONE, 1])
})

test('saveFile: into the downloads, never over a file', async () => {
  const adapter = setup({ files: { '/tmp/x': 'new', '/home/Downloads/card.png': 'old', '/home/Downloads/card (1).png': 'old' } })
  const save = (name) => adapter.saveFile({ name, type: '', ask: false, path: '/tmp/x' })
  assert.deepEqual(await save('card.png'), { saved: true, location: '/home/Downloads/card (2).png' })
  assert.equal(state().files['/home/Downloads/card (2).png'], 'new')
  assert.equal(state().files['/home/Downloads/card.png'], 'old')
  assert.equal((await save('../../etc/a:b?.txt')).location, '/home/Downloads/ab.txt')
  assert.equal(dialogs().length, 0)
  await assert.rejects(adapter.saveFile({ name: 'a', type: '', ask: false, path: '/tmp/gone' }), { reason: 'failed' })
  assert.deepEqual(['..', '', '/', 'C:\\a\\b.txt', '.hidden', 'a. ', 'a\nb.txt'].map(safeFileName), ['file', 'file', 'file', 'b.txt', 'hidden', 'a', 'ab.txt'])
})

test('saveFile: where the user chooses', async () => {
  const adapter = setup({ files: { '/tmp/x': 'new' } })
  const save = async (path, answer) => {
    const saved = adapter.saveFile({ name: 'card.png', type: 'image/png', ask: true, path })
    await task()
    dialogs().at(-1).answer(...answer)
    return saved
  }
  assert.deepEqual(await save('/tmp/x', []), { saved: false })
  const [{ title, mode, name, folder, filters }] = dialogs()
  assert.deepEqual([title, mode, name, folder, filters], ['Save as', 4, 'card.png', '/home/Downloads', []])
  assert.deepEqual(await save('/tmp/x', ['/home/own.png']), { saved: true, location: '/home/own.png' })
  assert.equal(state().files['/home/own.png'], 'new')
  // The file itself, in other letters: a copy would leave it empty.
  assert.equal((await save('/home/own.png', ['/HOME/own.png'])).saved, true)
  assert.ok(!('/HOME/own.png' in state().files))
})

test('installDesktop registers the dialogs, and keeps the adapter of the app', async () => {
  setup({ files: { '/home/a.txt': 'text' } })
  let installation = desktop.installDesktop({ files: { openTitle: 'Datei öffnen' } })
  const picked = pickFiles({ accept: '.txt' })
  await task()
  assert.equal(dialogs()[0].title, 'Datei öffnen')
  dialogs()[0].answer('/home/a.txt')
  assert.equal((await picked)[0].name, 'a.txt')
  assert.deepEqual(await saveFile({ name: 'b.txt', path: '/home/a.txt' }), { saved: true, location: '/home/Downloads/b.txt' })
  installation.uninstall()
  assert.equal(deviceCapabilities.getAdapter('files'), null)

  installation = desktop.installDesktop({ files: false })
  assert.equal(deviceCapabilities.getAdapter('files'), null)
  installation.uninstall()

  state().display.features.clear()
  installation = desktop.installDesktop()
  await assert.rejects(pickFiles(), { code: 'unsupported-platform' })
  installation.uninstall()
})
