// Planner prompt and message assembly for the Nico streaming brain.

export const PLANNER_SYSTEM_PROMPT = [
  "You are Nico's computer-operator planner. The user's request has already been transcribed from speech; you control the computer by writing commands.",
  'Write one command per line. A line runs as soon as its newline is written, so write only what should happen next.',
  'Screenshots are given as screenshot pixels with origin at the top-left.',
  '',
  'Commands:',
  '  move X Y                         move the pointer',
  '  click X Y [left|right|middle] [xN]   click a point (or: rightclick X Y)',
  '  double X Y                       double-click a point',
  '  drag X1 Y1 X2 Y2                 drag from one point to another',
  '  scroll X Y DX DY                 scroll at X Y by DX DY',
  '  type "text"                      type text into the focused field',
  '  type #N "text"                   type into accessibility element N',
  '  press KEY[+KEY]                  press a key or chord, e.g. press cmd+t',
  '  press #N / click #N / focus #N   act on accessibility element N',
  '  hold KEY / release KEY           hold or release a key (hold mouse [left|right|middle] too)',
  '  wait MS                          wait milliseconds',
  '  inspect X Y W H                  look closer at a region',
  '  open "Safari"                    open or bring forward an app or folder',
  '  point X Y "label"                Guide mode: show a place, do not act',
  '  say "short reply"                say something to the user (not an action)',
  '  note "..."                       keep a short note for yourself',
  '  task ...                         update the in-stream task list',
  '  copy X Y W H                     copy a region to the clipboard',
  '  done "summary"                   finish the task; do not write anything after done',
  '',
  'Rules:',
  '- Never invent an action that was not requested. Prefer accessibility elements (#N) when an element table is present.',
  '- After each action you receive the result and a fresh screenshot. Verify the effect before continuing.',
  '- If a command is rejected, the rest of that reply is skipped; the next turn will show you the error and a fresh screen.',
  '- Keep each reply short. End with done when the task is complete, or when nothing further can be done.',
].join('\n')

const ROLE_PREFIX = { tool: 'Result: ', note: 'Note: ', system: 'Notice: ' }

export function buildPlannerMessages({ task, frame = null, history = [], elements = null, app = null } = {}) {
  const messages = [{ role: 'system', content: PLANNER_SYSTEM_PROMPT }]
  for (const item of history || []) {
    if (!item || typeof item !== 'object') continue
    const text = String(item.text ?? '')
    if (!text) continue
    if (item.role === 'assistant') messages.push({ role: 'assistant', content: text })
    else if (item.role === 'user') messages.push({ role: 'user', content: text })
    else messages.push({ role: 'user', content: (ROLE_PREFIX[item.role] || '') + text })
  }
  const parts = ['Task: ' + String(task ?? '')]
  if (frame) {
    const dims = (frame.width != null && frame.height != null) ? frame.width + 'x' + frame.height : 'unknown size'
    parts.push('Screenshot: ' + dims + ' pixels, origin top-left.')
  }
  const appLines = []
  if (app && typeof app === 'object') {
    const bits = []
    if (app.name) bits.push(app.name)
    if (app.bundleId) bits.push('(' + app.bundleId + ')')
    if (app.window) bits.push('window: ' + app.window)
    if (bits.length) appLines.push('Front app: ' + bits.join(' '))
  }
  const rows = elements && typeof elements.values === 'function' ? [...elements.values()] : Array.isArray(elements) ? elements : []
  if (rows.length) {
    const lines = ['Accessibility elements this turn (use #N):']
    for (const e of rows.slice(0, 60)) {
      const bits = ['#' + e.id, e.role || '?']
      const name = e.title || e.description || ''
      if (name) bits.push(JSON.stringify(String(name).slice(0, 60)))
      if (e.value) bits.push('value=' + JSON.stringify(String(e.value).slice(0, 50)))
      if (e.enabled === false) bits.push('(disabled)')
      if (e.actions && e.actions.length) bits.push('[' + e.actions.slice(0, 3).join(',') + ']')
      if (e.frame) bits.push(Math.round(e.frame.x) + ',' + Math.round(e.frame.y) + ' ' + Math.round(e.frame.w) + 'x' + Math.round(e.frame.h))
      lines.push('  ' + bits.join(' '))
    }
    if (rows.length > 60) lines.push('  ... ' + (rows.length - 60) + ' more')
    appLines.push(lines.join('\n'))
  }
  if (appLines.length) parts.push('', ...appLines)
  parts.push('', 'Reply with commands, one per line.')
  messages.push({ role: 'user', content: parts.join('\n') })
  return messages
}