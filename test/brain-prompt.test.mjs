import test from 'node:test'
import assert from 'node:assert/strict'
import { VERBS } from '../lib/brain/grammar.mjs'
import { PLANNER_SYSTEM_PROMPT, buildPlannerMessages } from '../lib/brain/prompt.mjs'

test('the planner prompt documents every grammar verb and the done rule', () => {
  for (const v of VERBS) assert.ok(PLANNER_SYSTEM_PROMPT.includes(v), 'missing verb ' + v)
  assert.match(PLANNER_SYSTEM_PROMPT, /done/)
  assert.match(PLANNER_SYSTEM_PROMPT, /one command per line/i)
  assert.match(PLANNER_SYSTEM_PROMPT, /pixels/i)
})

test('buildPlannerMessages keeps roles and appends the task with frame dimensions', () => {
  const messages = buildPlannerMessages({
    task: '打开 Safari', frame: { width: 1440, height: 900 },
    history: [
      { role: 'assistant', text: 'click 10 10' },
      { role: 'tool', text: 'Action: click 10 10 -> ok' },
      { role: 'note', text: 'search field focused' },
    ],
  })
  assert.equal(messages[0].role, 'system')
  assert.equal(messages[0].content, PLANNER_SYSTEM_PROMPT)
  assert.equal(messages[1].role, 'assistant'); assert.equal(messages[1].content, 'click 10 10')
  assert.equal(messages[2].role, 'user'); assert.match(messages[2].content, /^Result: /)
  assert.equal(messages[3].role, 'user'); assert.match(messages[3].content, /^Note: /)
  const last = messages.at(-1)
  assert.equal(last.role, 'user')
  assert.match(last.content, /Task: 打开 Safari/)
  assert.match(last.content, /1440x900/)
})
