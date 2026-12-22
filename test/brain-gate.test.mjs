import test from 'node:test'
import assert from 'node:assert/strict'
import { createGate, heuristicGate } from '../lib/brain/gate.mjs'

test('default heuristic allows ordinary actions', () => {
  for (const c of [{ verb: 'click', x: 1, y: 2 }, { verb: 'scroll', direction: 'down' }, { verb: 'type', text: 'hello' }, { verb: 'open', text: 'Safari' }]) {
    assert.equal(heuristicGate(c).verdict, 'allow')
  }
})

test('sensitive text and quitting shortcuts need confirmation', () => {
  assert.equal(heuristicGate({ verb: 'type', text: 'my password is x' }).verdict, 'confirm')
  assert.equal(heuristicGate({ verb: 'type', text: '输入验证码' }).verdict, 'confirm')
  assert.equal(heuristicGate({ verb: 'press', key: 'Cmd+Q' }).verdict, 'confirm')
  assert.equal(heuristicGate({ verb: 'press', key: 'Cmd+Alt+Escape' }).verdict, 'confirm')
  assert.equal(heuristicGate({ verb: 'press', key: 'Cmd+C' }).verdict, 'allow')
})

test('createGate normalizes decisions and fails closed', async () => {
  const allow = await createGate().assess({ verb: 'click', x: 1, y: 1 }, {})
  assert.equal(allow.verdict, 'allow')
  const deny = await createGate({ decide: () => ({ verdict: 'deny', reason: 'nope' }) }).assess({}, {})
  assert.equal(deny.verdict, 'deny'); assert.equal(deny.reason, 'nope')
  const bad = await createGate({ decide: () => ({ verdict: 'maybe' }) }).assess({}, {})
  assert.equal(bad.verdict, 'deny')
  const threw = await createGate({ decide: async () => { throw new Error('boom') } }).assess({}, {})
  assert.equal(threw.verdict, 'deny')
  assert.match(threw.reason, /boom/)
  const nil = await createGate({ decide: () => null }).assess({}, {})
  assert.equal(nil.verdict, 'deny')
})
