import test from 'node:test'
import assert from 'node:assert/strict'
import { LineParser } from '../lib/brain/line-parser.mjs'

const opts = { width: 1000, height: 800 }

test('commands are emitted as soon as their newline arrives', () => {
  const p = new LineParser(opts)
  assert.deepEqual(p.feed('click 10 '), [])
  assert.deepEqual(p.feed('20'), [])
  const out = p.feed('\nclick 30 40\n')
  assert.equal(out.length, 2)
  assert.equal(out[0].verb, 'click'); assert.equal(out[0].x, 10)
  assert.equal(out[1].x, 30)
})

test('arbitrary chunk boundaries give the same commands', () => {
  const text = 'move 1 2\nclick 3 4\n'
  for (let cut = 0; cut <= text.length; cut++) {
    const p = new LineParser(opts)
    const a = p.feed(text.slice(0, cut))
    const b = p.feed(text.slice(cut))
    const all = [...a, ...b, ...p.flush()]
    assert.deepEqual(all.map(c => c.verb), ['move', 'click'], 'cut=' + cut)
  }
})

test('a quoted string split across chunks is still one command', () => {
  const p = new LineParser(opts)
  assert.deepEqual(p.feed('type "hel'), [])
  const out = p.feed('lo world"\n')
  assert.equal(out.length, 1)
  assert.equal(out[0].text, 'hello world')
  assert.deepEqual(p.feed('click 10 '), [])
})

test('flush parses an unterminated final line', () => {
  const p = new LineParser(opts)
  assert.deepEqual(p.feed('click 5 6'), [])
  const out = p.flush()
  assert.equal(out.length, 1)
  assert.equal(out[0].verb, 'click')
  assert.deepEqual(p.flush(), [])
})

test('done stops the rest of the reply', () => {
  const p = new LineParser(opts)
  const out = p.feed('click 1 1\ndone "ok"\nclick 2 2\nmove 3 3\n')
  assert.deepEqual(out.map(o => o.kind + ':' + o.verb), ['command:click', 'command:done', 'ignored:undefined', 'ignored:undefined'])
  assert.equal(out[2].reason, 'after-done')
  // even an invalid line after done is ignored, not rejected
  assert.equal(p.feed('click nope\n')[0].kind, 'ignored')
})

test('a rejected command skips the remaining lines of that reply', () => {
  const p = new LineParser(opts)
  const out = p.feed('click 99999 0\nmove 1 1\ndone "never"\n')
  assert.equal(out[0].kind, 'rejected')
  assert.equal(out[1].kind, 'ignored'); assert.equal(out[1].reason, 'after-rejected')
  assert.equal(out[2].kind, 'ignored')
  assert.equal(p.done, false)
})

test('blank lines do not disturb state and crlf works', () => {
  const p = new LineParser(opts)
  const out = p.feed('\n  \r\nclick 1 1\r\nsure, click the thing\r\n')
  assert.equal(out.length, 1)
  assert.equal(out[0].verb, 'click')
})