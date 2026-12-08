#!/usr/bin/env node
/** Inspect this vendored code closure only; never enumerate profiles or runtime data. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const seen = new Set(), external = new Set()
function walk(file) {
  const absolute = path.resolve(file)
  if (seen.has(absolute)) return
  if (!absolute.startsWith(root + path.sep)) throw new Error('Import leaves Tieba closure')
  seen.add(absolute)
  const text = fs.readFileSync(absolute, 'utf8')
  for (const match of text.matchAll(/(?:from\s*|import\s*\()\s*['"]([^'"]+)['"]/g)) {
    const spec = match[1]
    if (spec.startsWith('.')) walk(path.resolve(path.dirname(absolute), spec))
    else external.add(spec)
  }
}
walk(path.join(root, 'index.js'))
const npm = [...external].filter(name => !name.startsWith('node:'))
console.log(JSON.stringify({ ok: npm.length === 0, host: [...seen].map(file => path.relative(root, file)).sort(), resources: ['prompts/duty.md', 'SOURCE.json'], node: [...external].sort(), npm, systemCLI: ['curl'], dynamicInstallation: false }, null, 2))
process.exitCode = npm.length ? 1 : 0
