import test from 'node:test'
import assert from 'node:assert/strict'
import { createGate, heuristicGate, stricterGate } from '../lib/brain/gate.mjs'

test('a commit-looking click in a send task is confirm even if the decision model says allow', async () => {
  const gate = createGate({ decide: async () => ({ verdict: 'allow', reason: 'model says fine' }) })
  const r = await gate.assess(
    { verb: 'click', el: 5, element: { title: '发送' }, raw: 'click #5' },
    { task: '帮我把这封邮件发送出去' },
  )
  assert.equal(r.verdict, 'confirm', 'local floor must not be overridden to allow by the model')
  assert.match(r.reason, /发送|提交|付款/)
  // press Return in a send task is also confirm
  const r2 = await gate.assess({ verb: 'press', key: 'Return', raw: 'press Return' }, { task: '发送这封邮件' })
  assert.equal(r2.verdict, 'confirm')
  // a click on an unrelated button is not escalated just because the task is about sending
  const r3 = await gate.assess({ verb: 'click', el: 2, element: { title: '正文' }, raw: 'click #2' }, { task: '发送这封邮件' })
  assert.equal(r3.verdict, 'allow')
})

test('the local heuristic flags commit targets only for commit-like tasks', () => {
  assert.equal(heuristicGate({ verb: 'click', element: { title: 'Send' }, raw: 'click #4' }, { task: '发邮件' }).verdict, 'confirm')
  assert.equal(heuristicGate({ verb: 'press', key: 'Return' }, { task: '在文档里输入 hello' }).verdict, 'allow')
  assert.equal(heuristicGate({ verb: 'press', key: 'Cmd+S' }, { task: '保存文档' }).verdict, 'allow')
})

test('stricterGate never lowers a verdict', () => {
  assert.equal(stricterGate({ verdict: 'confirm' }, { verdict: 'allow' }).verdict, 'confirm')
  assert.equal(stricterGate({ verdict: 'allow' }, { verdict: 'deny' }).verdict, 'deny')
  assert.equal(stricterGate({ verdict: 'allow' }, { verdict: 'allow' }).verdict, 'allow')
  assert.equal(stricterGate(null, { verdict: 'allow' }).verdict, 'deny')
})
