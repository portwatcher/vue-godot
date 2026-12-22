// Compiles fixtures/cascade.css into the table that the Rust tests load.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCss } from '../dist/compiler/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const cascadeTable = path.join(root, 'native/core/tests/cascade.vgcss')
export const buildCascadeTable = () => compileCss(fs.readFileSync(path.join(root, 'fixtures/cascade.css'), 'utf8')).table

if (process.argv[1] === fileURLToPath(import.meta.url)) fs.writeFileSync(cascadeTable, buildCascadeTable())
