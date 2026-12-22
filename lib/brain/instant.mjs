// Zero-model fast path: whole-utterance commands that can run without a
// planner (scroll, a few keys, open an app, simple typing, repeat).
// Anything with extra clauses returns null and goes to the planner.
import { parseKeyCombo } from './grammar.mjs'

const ZH_KEYS = {
  '回车': 'Return', '回车键': 'Return', '换行': 'Return', '换行键': 'Return',
  '空格': 'Space', '空格键': 'Space', '退格': 'Delete', '退格键': 'Delete',
  '删除': 'Delete', '删除键': 'Delete', '制表': 'Tab', '制表符': 'Tab',
  '上': 'Up', '上键': 'Up', '上箭头': 'Up', '下': 'Down', '下键': 'Down', '下箭头': 'Down',
  '左': 'Left', '左键': 'Left', '左箭头': 'Left', '右': 'Right', '右键': 'Right', '右箭头': 'Right',
  'esc': 'Escape', '退出': 'Escape', '退出键': 'Escape', '退出键': 'Escape', 'tab': 'Tab',
}

const MULTI_STEP = /(然后|并且|并|接着|之后再|最后|而且|再|，|,|；|;)/
// "打开Lark给Jason发消息" is an open followed by a task, not an app whose
// name is the whole sentence. Such trailing work belongs to the planner.
const OPEN_TRAILING = /(给\s*\S|发给|发一条|发消息|发送|回复|告诉|搜索|查找|查一下|问一下|让我|帮我)/

const SCROLL = [
  [/^(?:往下?滚(?:动)?(?:一(?:下|屏|点|页))?|向下?滚(?:动)?(?:一(?:下|屏|点|页))?|往下?翻(?:页|一页|一下)?|向下?翻(?:页|一页|一下)?|滚下去|下滚|scroll down|page down|scroll a page down)$/i, { verb: 'scroll', direction: 'down', amount: 'page' }],
  [/^(?:往上?滚(?:动)?(?:一(?:下|屏|点|页))?|向上?滚(?:动)?(?:一(?:下|屏|点|页))?|往上?翻(?:页|一页|一下)?|向上?翻(?:页|一页|一下)?|滚上去|上滚|scroll up|page up|scroll a page up)$/i, { verb: 'scroll', direction: 'up', amount: 'page' }],
  [/^(?:滚到底(?:部)?|滚到(?:页面)?底部|滚到最下面|滚到最底(?:下|部)?|scroll to (?:the )?bottom|scroll to (?:the )?end|go to (?:the )?bottom)$/i, { verb: 'scroll', direction: 'down', amount: 'end' }],
  [/^(?:滚到顶(?:部)?|滚到(?:页面)?顶部|滚到最上面|滚回顶部|scroll to (?:the )?top|go to (?:the )?top)$/i, { verb: 'scroll', direction: 'up', amount: 'end' }],
  [/^(?:往左滚|向左滚|scroll left)$/i, { verb: 'scroll', direction: 'left', amount: 'page' }],
  [/^(?:往右滚|向右滚|scroll right)$/i, { verb: 'scroll', direction: 'right', amount: 'page' }],
]

function norm(text) {
  return String(text ?? '').trim().replace(/^[，,。\s]+/, '').replace(/[，,。.!！?？~～\s]+$/g, '')
}

function zhKey(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (ZH_KEYS[s]) return ZH_KEYS[s]
  const low = s.toLowerCase()
  if (ZH_KEYS[low]) return ZH_KEYS[low]
  return parseKeyCombo(s)
}

export function matchInstant(input, { last = null } = {}) {
  const raw = norm(input)
  if (!raw) return null

  for (const [re, action] of SCROLL) {
    if (re.test(raw)) return { action: { ...action }, raw }
  }

  if (/^(?:again|do it again|repeat(?: that)?|再来(?:一次|一点)?|重复一次|再试一次)$/i.test(raw)) {
    if (!last || !last.action) return null
    return { action: { ...last.action, repeat: true }, raw }
  }

  // "再滚一点" / "再往下滚一点": a little more scrolling. Reuse the last
  // scroll direction when there was one; otherwise default to scrolling down.
  const more = raw.match(/^(?:再|继续)(?:往)?(上|下|左|右)?(?:滚|翻|滑动?)(?:一点|一下|一屏|一页|一点吧|些)?$/)
  if (more) {
    const dirMap = { '上': 'up', '下': 'down', '左': 'left', '右': 'right' }
    let direction = more[1] ? dirMap[more[1]] : null
    if (!direction && last && last.action && last.action.verb === 'scroll') direction = last.action.direction
    if (!direction) direction = 'down'
    return { action: { verb: 'scroll', direction, amount: 'little', repeat: true }, raw }
  }

  let m = raw.match(/^按(?:一下)?\s*(.+?)(?:键)?$/) || raw.match(/^敲(?:一下)?\s*(.+?)(?:键)?$/)
  if (m) {
    const key = zhKey(m[1])
    if (key) return { action: { verb: 'press', key }, raw }
    return null
  }
  m = raw.match(/^press\s+(.+)$/i)
  if (m) {
    const key = parseKeyCombo(m[1])
    if (key) return { action: { verb: 'press', key }, raw }
    return null
  }

  m = raw.match(/^(?:打开|开一下|启动)\s*(.+)$/) || raw.match(/^(?:open|launch)\s+(.+)$/i)
  if (m) {
    let target = m[1].trim().replace(/^["'\u201c\u2018]|["'\u201d\u2019]$/g, '').trim()
    target = target.replace(/^一下\s*/, '').trim()
    if (!target || MULTI_STEP.test(target) || OPEN_TRAILING.test(target)) return null
    return { action: { verb: 'open', text: target }, raw }
  }

  m = raw.match(/^(?:输入|打字)\s*(.+)$/) || raw.match(/^type\s+(.+)$/i)
  if (m) {
    let text = m[1].trim().replace(/^["'\u201c\u2018]|["'\u201d\u2019]$/g, '')
    if (!text || MULTI_STEP.test(text)) return null
    return { action: { verb: 'type', text }, raw }
  }

  return null
}