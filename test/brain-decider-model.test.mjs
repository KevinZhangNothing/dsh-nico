import test from 'node:test'
import assert from 'node:assert/strict'
import { createRiskDeciderModel, parseRiskAnswer } from '../lib/brain/decider-model.mjs'

test('parseRiskAnswer accepts JSON-only answers and rejects junk', () => {
  assert.deepEqual(parseRiskAnswer('{"verdict":"confirm","reason":"sends a message"}'), { verdict: 'confirm', reason: 'sends a message' })
  assert.equal(parseRiskAnswer('allow'), null)
  assert.equal(parseRiskAnswer('{"verdict":"maybe"}'), null)
  assert.equal(parseRiskAnswer('{"verdict":"allow"}').verdict, 'allow')
})

test('the risk decider asks the model with the task and command and returns its verdict', async () => {
  let seen = null
  const decide = createRiskDeciderModel({ complete: async (p) => { seen = p; return '{"verdict":"deny","reason":"unrelated"}' } })
  const r = await decide({ verb: 'click', x: 1, y: 2 }, { task: '发送邮件' })
  assert.deepEqual(r, { verdict: 'deny', reason: 'unrelated' })
  assert.match(seen.system, /allow/)
  assert.match(seen.user, /发送邮件/)
  assert.match(seen.user, /"verb":"click"/)
})

test('model errors, invalid answers and timeouts fall back to the local heuristic', async () => {
  const ex = { verb: 'type', text: 'my password' }
  const broken = createRiskDeciderModel({ complete: async () => { throw new Error('down') } })
  assert.equal((await broken(ex, {})).verdict, 'confirm')
  const junk = createRiskDeciderModel({ complete: async () => 'I think it is fine' })
  assert.equal((await junk({ verb: 'click', x: 1, y: 1 }, {})).verdict, 'allow')
  const slow = createRiskDeciderModel({ complete: () => new Promise(() => {}), timeoutMs: 60 })
  const t0 = Date.now()
  assert.equal((await slow({ verb: 'click', x: 1, y: 1 }, {})).verdict, 'allow')
  assert.ok(Date.now() - t0 < 1000)
})
