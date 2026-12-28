import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// The client is CommonJS for the runtime in Godot, and this package is not.
const client = { exports: {} }
vm.runInThisContext(`(exports) => {${fs.readFileSync(new URL('../dist/client/modules.js', import.meta.url), 'utf-8')}\n}`)(client.exports)
const { Modules } = client.exports

const typesIn = (file) =>
  [...fs.readFileSync(new URL(file, import.meta.url), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/export interface (\w+) \{([\s\S]*?)\n\}/g)]
    .map(([, name, body]) => `${name}: ${body.split('\n').map((line) => line.trim()).filter(Boolean).join('; ')}`)

test('the client in the app has the types of the manifest that the command writes', () => {
  assert.deepEqual(typesIn('../client/manifest.ts'), typesIn('../src/dev/protocol.ts'))
})

/**
 * An app of modules that are functions: `(exports, load, hot, log) => void`. A change of a function is a new version, and
 * its first line can say `script:<name>` as the hash of a component without its template.
 */
class App {
  log = []
  functions = {}
  constructor(functions, entry = 'main') {
    this.modules = new Modules(this.next(functions), {
      base: 'res:/',
      external: (name) => ({ name }),
      read: (url, { version }) => ({ version, run: this.runOf(url) }),
    })
    this.main = this.modules.load(entry)
  }
  next(functions) {
    this.functions = { ...this.functions, ...functions }
    const modules = Object.entries(this.functions).filter(([, run]) => run)
    return {
      build: String(Math.random()),
      setup: [],
      modules: Object.fromEntries(modules.map(([url, run]) => [url, { file: url, version: run.toString(), script: /script:\w+/.exec(run.toString())?.[0] }])),
    }
  }
  runOf(url) {
    const run = this.functions[url]
    return (exports, load) => run(exports, load, this.modules.load('/@vite/client').createHotContext(url), this.log)
  }
  /** Returns the reason for a new start, or what the modules wrote to the log. */
  change(functions) {
    const manifest = this.next(functions)
    const plan = this.modules.plan(manifest)
    if (plan.reason) return plan.reason
    this.log.length = 0
    this.update = this.modules.prepare(plan, manifest)
    this.update.apply()
    this.modules.prune()
    return this.log
  }
}

const component = (text) => (exports, _load, hot, log) => {
  exports.text = text
  hot.accept((updated) => log.push(updated))
}
const main = (exports, load) => {
  exports.child = load('child')
}

test('a module that accepts itself runs again, and its importers stay', () => {
  const app = new App({ main, child: component('one') })
  const { child } = app.main
  const [updated] = app.change({ child: (exports, _load, hot, log) => { exports.text = 'two'; hot.accept((next) => log.push(next)) } })
  assert.equal(updated.text, 'two')
  // As in a browser: who imported the old module keeps it, and Vue changes the component itself.
  assert.equal(app.main.child, child)
})

test('a change goes up to the module that accepts it, and through none that does not', () => {
  const app = new App({
    main,
    child: (exports, load, hot, log) => {
      exports.text = load('words').text
      hot.accept(({ text }) => log.push(text))
    },
    words: (exports) => { exports.text = 'one' },
  })
  assert.deepEqual(app.change({ words: (exports) => { exports.text = 'two' } }), ['two'])
  assert.match(app.change({ main: (exports) => { exports.child = null } }), /nothing accepts a change of main/)
})

test('a component keeps its state only when nothing but its template is new', () => {
  const app = new App({
    main,
    child: (_exports, load, hot, log) => { 'script:a'; load('words'); hot.accept((next) => log.push(next._rerender_only)) },
    words: (exports) => { exports.text = 'one' },
  })
  assert.deepEqual(app.change({ child: (_exports, load, hot, log) => { 'script:a'; 'template 2'; load('words'); hot.accept((next) => log.push(next._rerender_only)) } }), [true])
  assert.deepEqual(app.change({ child: (_exports, load, hot, log) => { 'script:b'; 'template 2'; load('words'); hot.accept((next) => log.push(next._rerender_only)) } }), [false])
  // The code that it imports is a part of its script.
  assert.deepEqual(app.change({ words: (exports) => { exports.text = 'two' } }), [false])
})

test('code that throws leaves the old modules as they were', () => {
  const app = new App({ main, child: component('one') })
  assert.throws(() => app.change({ child: () => { throw new Error('broken') } }), /broken/)
  // The repaired code is a change of the code that runs, not of the broken one.
  const [updated] = app.change({ child: (exports, _load, hot, log) => { exports.text = 'repaired'; hot.accept((next) => log.push(next)) } })
  assert.equal(updated.text, 'repaired')
  app.log.length = 0
  app.update.undo()
  assert.deepEqual(app.log.map(({ text }) => text), ['one'])
})

test('a module gives its data to the next version, and ends when nothing imports it', () => {
  const ends = []
  const counter = (step) => (exports, _load, hot) => {
    exports.step = step
    hot.data.count = (hot.data.count ?? 0) + 1
    exports.count = hot.data.count
    hot.accept()
    hot.dispose(() => ends.push('dispose'))
    hot.prune(() => ends.push('prune'))
  }
  const parent = (exports, load, hot) => {
    exports.counter = load('counter')
    hot.accept()
  }
  const app = new App({ main, child: parent, counter: counter(1) })
  app.change({ counter: (exports, _load, hot) => { exports.count = ++hot.data.count; hot.accept(); hot.prune(() => ends.push('prune')) } })
  assert.equal(app.modules.load('counter').count, 2)
  assert.deepEqual(ends, ['dispose'])
  app.change({ child: (_exports, _load, hot) => hot.accept(), counter: null })
  assert.deepEqual(ends, ['dispose', 'prune'])
})

test('a module can refuse an update that it accepted', () => {
  const app = new App({ main, child: component('one') })
  app.change({ child: (_exports, _load, hot) => { hot.accept(); hot.invalidate() } })
  assert.match(app.modules.refusedPlan().reason, /nothing accepts a change of main/)
  assert.equal(app.modules.refusedPlan(), null)
})

test('the importers of a module that refuses get the change, each once', () => {
  let runs = 0
  const app = new App({
    main,
    child: (exports, load, hot, log) => {
      'script:a'
      exports.text = load('low').text
      hot.accept(({ text, _rerender_only }) => {
        log.push(text, _rerender_only)
        hot.invalidate()
      })
    },
    low: (exports, _load, hot) => { exports.text = 'one'; hot.accept(() => hot.invalidate()) },
  })
  const low = (exports, _load, hot) => { exports.text = 'two'; runs++; hot.accept(() => hot.invalidate()) }
  assert.deepEqual(app.change({ low }), [], 'low takes it first')
  const plan = app.modules.refusedPlan()
  assert.deepEqual([[...plan.again], plan.updates, plan.reason], [['child'], [{ by: 'child', accepted: 'child' }], undefined])
  app.modules.prepare(plan, app.modules.manifest).apply()
  // The component starts again, although its own script is the same.
  assert.deepEqual(app.log, ['two', false])
  assert.equal(runs, 1, 'low runs already')
  assert.match(app.modules.refusedPlan().reason, /nothing accepts a change of main/)
  assert.equal(app.modules.refusedPlan(), null)
})

test('a module can ask for a new start of the app', () => {
  const app = new App({ main, child: component('one') })
  app.change({ child: (_exports, _load, hot) => { hot.accept(); hot.send('vue-godot:reopen', 'the add-on is too old') } })
  assert.equal(app.modules.refusedPlan().reason, 'the add-on is too old')
  assert.equal(app.modules.refusedPlan(), null)
})

test('a listener that throws does not stop the update', (t) => {
  t.mock.method(console, 'error', () => {})
  const seen = []
  const app = new App({
    main,
    child: (_exports, _load, hot) => {
      hot.on('vite:beforeUpdate', () => { throw new Error('bad listener') })
      hot.on('vite:beforeUpdate', () => seen.push('next'))
    },
  })
  app.modules.emit('vite:beforeUpdate', {})
  assert.deepEqual(seen, ['next'])
  assert.match(String(console.error.mock.calls[0].arguments[1]), /bad listener/)
})
