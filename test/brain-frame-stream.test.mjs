import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFrameStream } from '../lib/brain/frame-stream.mjs'

test('frames are sampled only after start, emitted only when the screenshot changes, and stop cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-frame-stream-'))
  const file = join(dir, 'f.jpg')
  writeFileSync(file, 'AAAA')
  let reads = 0
  const changes = []
  const stream = createFrameStream({
    capture: async () => { reads++; return { path: file, width: 100, height: 80, app: { name: 'X' } } },
    intervalMs: 60,
    now: () => 1000 + changes.length,
    onChange: (f) => changes.push(f),
  })
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(reads, 0)
  assert.equal(stream.active, false)
  stream.start({ path: file, width: 100, height: 80, app: { name: 'X' }, t: 5 })
  await new Promise((r) => setTimeout(r, 160))
  assert.ok(reads >= 1, 'sampling began after start')
  assert.equal(changes.length, 0, 'unchanged screen does not emit')
  writeFileSync(file, 'BBBB')
  await new Promise((r) => setTimeout(r, 140))
  assert.equal(changes.length, 1, 'changed screen emits once')
  assert.equal(typeof changes[0].t, 'number')
  const changeTime = changes[0].t
  await new Promise((r) => setTimeout(r, 140))
  assert.equal(changes.length, 1, 'same content again is not re-emitted')
  stream.stop()
  const readsAfterStop = reads
  await new Promise((r) => setTimeout(r, 160))
  assert.equal(reads, readsAfterStop, 'no captures after stop')
  assert.equal(stream.active, false)
  assert.equal(stream.latest.t, changeTime)
})

test('shouldCapture false suspends sampling (e.g. while an action is in flight)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-frame-stream-'))
  const file = join(dir, 'f.jpg')
  writeFileSync(file, 'AAAA')
  let ok = false, reads = 0
  const stream = createFrameStream({ capture: async () => { reads++; return { path: file, width: 10, height: 10 } }, intervalMs: 40, shouldCapture: () => ok })
  stream.start()
  await new Promise((r) => setTimeout(r, 130))
  assert.equal(reads, 0)
  ok = true
  await new Promise((r) => setTimeout(r, 100))
  assert.ok(reads >= 1)
  stream.stop()
})