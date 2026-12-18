import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendTiming, createTurnTiming } from '../lib/timing.mjs'

test('marks are milliseconds since the turn started; first write wins', () => {
  let t = 1000
  const tm = createTurnTiming(() => t)
  t = 1050; tm.mark('up')
  t = 1150; tm.mark('up')      // duplicate keeps the first
  t = 1300; tm.mark('stt-done')
  const d = tm.data({ ok: true })
  assert.equal(d.at, new Date(1000).toISOString())
  assert.equal(d.up, 50)
  assert.equal(d['stt-done'], 300)
  assert.equal(d.ok, true)
})

test('appendTiming appends one JSON line per turn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-timing-'))
  const file = join(dir, 'timing.jsonl')
  assert.equal(appendTiming({ at: 'a', up: 1 }, file), true)
  assert.equal(appendTiming({ at: 'b', up: 2 }, file), true)
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(lines, [{ at: 'a', up: 1 }, { at: 'b', up: 2 }])
  rmSync(dir, { recursive: true, force: true })
})

test('a write failure returns false instead of throwing', () => {
  assert.equal(appendTiming({}, '/dev/null/nope/timing.jsonl'), false)
})
