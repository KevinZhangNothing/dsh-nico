import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLine, parseKeyCombo } from '../lib/brain/grammar.mjs'

const opts = { width: 1000, height: 800 }

test('click parses coordinates, button and count', () => {
  assert.deepEqual(parseLine('click 320 210', opts), { kind: 'command', verb: 'click', x: 320, y: 210, button: 'left', count: 1, raw: 'click 320 210' })
  const r = parseLine('click 10,20 right x2', opts)
  assert.equal(r.verb, 'click'); assert.equal(r.button, 'right'); assert.equal(r.count, 2)
  const d = parseLine('double 30 40', opts)
  assert.equal(d.verb, 'click'); assert.equal(d.count, 2)
  const rc = parseLine('rightclick 30 40', opts)
  assert.equal(rc.button, 'right'); assert.equal(rc.count, 1)
})

test('move, drag, scroll and wait', () => {
  assert.deepEqual({ x: 1, y: 2, ...pick(parseLine('move 1 2', opts)) }, { x: 1, y: 2, kind: 'command', verb: 'move' })
  const dg = parseLine('drag 1 2 300 400', opts)
  assert.equal(dg.verb, 'drag'); assert.equal(dg.x2, 300); assert.equal(dg.y2, 400)
  const sc = parseLine('scroll 500 400 0 -570', opts)
  assert.equal(sc.verb, 'scroll'); assert.equal(sc.dy, -570)
  assert.equal(parseLine('wait 500', opts).ms, 500)
})
function pick(o) { const { x, y, kind, verb } = o; return { x, y, kind, verb } }

test('type/say/done/open parse quoted and bare text', () => {
  assert.equal(parseLine('type "hello world"', opts).text, 'hello world')
  assert.equal(parseLine('type hello', opts).text, 'hello')
  assert.equal(parseLine('type "say \\"hi\\""', opts).text, 'say "hi"')
  assert.equal(parseLine('say "完成。"', opts).text, '完成。')
  assert.equal(parseLine('done "打开并输入"', opts).summary, '打开并输入')
  assert.equal(parseLine('done', opts).summary, '')
  assert.equal(parseLine('open "Safari"', opts).text, 'Safari')
  assert.equal(parseLine('note "先用搜索框"', opts).text, '先用搜索框')
  assert.equal(parseLine('task done 1', opts).text, 'done 1')
})

test('press combos and hold/release', () => {
  assert.equal(parseLine('press cmd+t', opts).key, 'Cmd+T')
  assert.equal(parseLine('press return', opts).key, 'Return')
  assert.equal(parseLine('press cmd shift t', opts).key, 'Cmd+Shift+T')
  assert.equal(parseLine('hotkey ctrl+c', opts).key, 'Ctrl+C')
  assert.deepEqual(pickScroll(parseLine('hold mouse right', opts)), { what: 'mouse', button: 'right' })
  assert.equal(parseLine('hold shift', opts).key, 'Shift')
  assert.equal(parseLine('release a', opts).key, 'A')
  assert.equal(parseKeyCombo('cmd++'), null)
})
function pickScroll(o) { return { what: o.what, button: o.button } }

test('element commands require a table and respect enabled', () => {
  const elements = new Map([[3, { id: 3, name: 'Send', enabled: true }], [4, { id: 4, name: 'Disabled', enabled: false }]])
  const o = { ...opts, elements }
  const p = parseLine('press #3', o)
  assert.equal(p.verb, 'press'); assert.equal(p.el, 3)
  assert.equal(parseLine('type #3 "hi"', o).text, 'hi')
  assert.equal(parseLine('focus #3', o).el, 3)
  assert.equal(parseLine('point #3 "Send button"', o).label, 'Send button')
  assert.equal(parseLine('click #3', o).el, 3)
  // no element table -> rejected, not prose
  assert.equal(parseLine('press #3', opts).kind, 'rejected')
  // unknown or disabled element -> rejected
  assert.equal(parseLine('press #99', o).kind, 'rejected')
  assert.equal(parseLine('press #4', o).kind, 'rejected')
  // plain object table works too
  assert.equal(parseLine('press #3', { ...opts, elements: { 3: { enabled: true } } }).kind, 'command')
})

test('tolerance: bullets, numbering, code wraps, call syntax, smart quotes, Chinese comma', () => {
  assert.equal(parseLine('- click 10 10', opts).verb, 'click')
  assert.equal(parseLine('1. click 10 10', opts).verb, 'click')
  assert.equal(parseLine('2) click 10 10', opts).verb, 'click')
  assert.equal(parseLine('click(10, 20)', opts).x, 10)
  assert.equal(parseLine('click(10，20)', opts).y, 20)
  assert.equal(parseLine('\x60click 10 10\x60', opts).verb, 'click')
  assert.equal(parseLine('type “hello”', opts).text, 'hello')
  assert.equal(parseLine('\x60\x60\x60', opts), null)
  assert.equal(parseLine('// click 1 1', opts), null)
  assert.equal(parseLine('# click 1 1', opts), null)
})

test('prose is ignored, malformed commands are rejected', () => {
  assert.equal(parseLine('Click the button in the corner.', opts), null)
  assert.equal(parseLine('I will click it next.', opts), null)
  assert.equal(parseLine('', opts), null)
  assert.equal(parseLine('blablabla', opts), null)
  for (const line of ['click 5000 1', 'click -1 1', 'click 1 1 purple', 'click 1 1 x9', 'drag 1 2 3', 'scroll 1 2 3', 'wait -5', 'wait abc', 'press', 'press cmd++', 'type', 'type "unterminated', 'open ""', 'inspect 0 0 0 10', 'move 1 2 3', 'focus 3']) {
    const r = parseLine(line, opts)
    assert.equal(r?.kind, 'rejected', line + ' -> ' + JSON.stringify(r))
  }
  // without frame dimensions negative is still rejected; positive accepted
  assert.equal(parseLine('click 5000 1').kind, 'command')
})

test('point with optional label', () => {
  const p = parseLine('point 100 200 "Apply button"', opts)
  assert.equal(p.label, 'Apply button')
  assert.equal(parseLine('point 100 200', opts).label, '')
  assert.equal(parseLine('point 100 200 : hi', opts).kind, 'rejected')
  assert.equal(parseLine('inspect 10 20 100 50', opts).w, 100)
  assert.equal(parseLine('copy 10 20 100 50', opts).w, 100)
})
