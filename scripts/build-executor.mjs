// Build the native NicoExec helper used by lib/brain/executor.mjs.
// Usage: node scripts/build-executor.mjs [--force]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'native', 'executor', 'NicoExec.swift')
const outDir = join(root, 'native', 'executor')
const out = join(outDir, 'nico-exec')
const force = process.argv.includes('--force')

export function buildExecutor({ quiet = false } = {}) {
  if (!existsSync(src)) throw new Error('missing ' + src)
  if (!force && existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) return { built: false, out }
  mkdirSync(outDir, { recursive: true })
  const r = spawnSync('swiftc', ['-O', '-swift-version', '5', '-parse-as-library', src, '-o', out], { encoding: 'utf8' })
  if (r.status !== 0) {
    throw new Error('swiftc failed: ' + ((r.stderr || r.stdout || '').trim().split('\n').slice(-8).join('\n')))
  }
  if (!quiet) console.log('[dsh-nico] built ' + out)
  return { built: true, out }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = buildExecutor()
  if (!r.built) console.log('[dsh-nico] executor up to date')
}
