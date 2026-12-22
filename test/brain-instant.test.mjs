import test from 'node:test'
import assert from 'node:assert/strict'
import { matchInstant } from '../lib/brain/instant.mjs'

test('scroll commands in Chinese and English', () => {
  for (const t of ['往下滚', '往下滚一下', '向下滚动', '往下滚一点', '滚下去', 'scroll down', 'page down']) {
    assert.deepEqual(matchInstant(t).action, { verb: 'scroll', direction: 'down', amount: 'page' }, t)
  }
  for (const t of ['往上滚', '向上滚动', 'scroll up']) {
    assert.deepEqual(matchInstant(t).action, { verb: 'scroll', direction: 'up', amount: 'page' }, t)
  }
  assert.deepEqual(matchInstant('滚到底').action, { verb: 'scroll', direction: 'down', amount: 'end' })
  assert.deepEqual(matchInstant('滚到页面底部').action, { verb: 'scroll', direction: 'down', amount: 'end' })
  assert.deepEqual(matchInstant('滚到顶部').action, { verb: 'scroll', direction: 'up', amount: 'end' })
})

test('key pushes, including Chinese key names', () => {
  assert.deepEqual(matchInstant('按回车').action, { verb: 'press', key: 'Return' })
  assert.deepEqual(matchInstant('按一下回车键').action, { verb: 'press', key: 'Return' })
  assert.deepEqual(matchInstant('按空格').action, { verb: 'press', key: 'Space' })
  assert.deepEqual(matchInstant('按 esc').action, { verb: 'press', key: 'Escape' })
  assert.deepEqual(matchInstant('press cmd+t').action, { verb: 'press', key: 'Cmd+T' })
  assert.deepEqual(matchInstant('press escape').action, { verb: 'press', key: 'Escape' })
})

test('open and type fast paths', () => {
  assert.deepEqual(matchInstant('打开 Safari').action, { verb: 'open', text: 'Safari' })
  assert.deepEqual(matchInstant('open Notes').action, { verb: 'open', text: 'Notes' })
  assert.deepEqual(matchInstant('输入 hello').action, { verb: 'type', text: 'hello' })
  assert.deepEqual(matchInstant('输入“你好”').action, { verb: 'type', text: '你好' })
})

test('again replays the last instant action only when there is one', () => {
  const last = { action: { verb: 'scroll', direction: 'down', amount: 'page' } }
  assert.deepEqual(matchInstant('再来一次', { last }).action, { verb: 'scroll', direction: 'down', amount: 'page', repeat: true })
  assert.equal(matchInstant('again'), null)
})

test('multi-step or ambiguous requests fall through to the planner', () => {
  for (const t of ['滚到底然后截图', '打开 Safari 并且新建标签', '输入我的邮箱然后发送', '把窗口拖到右边', '帮我点一下发送', '去搜索一下天气预报', '']) {
    assert.equal(matchInstant(t), null, t)
  }
})

test('an open followed by a task goes to the planner, not the instant opener', () => {
  assert.equal(matchInstant('打开Lark给jason发一条消息。'), null)
  assert.equal(matchInstant('打开Lark 给 Jason 发消息'), null)
  assert.equal(matchInstant('打开Lark发一条消息'), null)
})

test('pure open commands still match, including corrected Lark text', async () => {
  const { applyCorrections } = await import('../lib/hotwords.mjs')
  assert.deepEqual(matchInstant('打开Lark').action, { verb: 'open', text: 'Lark' })
  assert.deepEqual(matchInstant('打开 Lark').action, { verb: 'open', text: 'Lark' })
  assert.deepEqual(matchInstant(applyCorrections('And luck。', {})).action, { verb: 'open', text: 'Lark' })
  assert.deepEqual(matchInstant(applyCorrections('打开Luck', {})).action, { verb: 'open', text: 'Lark' })
  const corrected = applyCorrections('打开Luck给jason发一条消息。', {})
  assert.equal(corrected, '打开Lark给jason发一条消息。')
  assert.equal(matchInstant(corrected), null, 'the corrected multi-clause phrase goes to the planner')
})