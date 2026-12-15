// Loads host_v8.node, which creates its own V8 isolate and runs the workloads.
//   node [V8 flags] run-v8.cjs <engine label> prelude.js main.js args...
const path = require('node:path')
const [label, ...args] = process.argv.slice(2)
process.env.HOST_ENGINE = label
process.env.HOST_ARGS = args.join('\x1f')
const addon = path.join(__dirname, '..', 'build', 'bin', 'host_v8.node')
process.dlopen({ exports: {} }, addon)
