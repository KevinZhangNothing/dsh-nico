// Line-command grammar for the Nico streaming planner (Freefall-style).
// One command per line, executed as soon as its newline arrives.
//
// parseLine(line, { width, height, elements }) returns:
//   { kind: 'command', verb, ...args, raw }  a valid command
//   { kind: 'rejected', raw, reason }        a malformed command line
//   null                                     blank line, prose, or comment

const NUM_RE = /^-?\d+(?:\.\d+)?$/

const ALIASES = {
  doubleclick: 'double', double_click: 'double',
  rightclick: 'rightclick', right_click: 'rightclick',
  mouse_move: 'move', hover: 'move',
  key: 'press', hotkey: 'press', keypress: 'press',
  sleep: 'wait',
}

export const VERBS = new Set([
  'move', 'click', 'double', 'rightclick', 'drag', 'scroll', 'type', 'press',
  'hold', 'release', 'wait', 'say', 'done', 'open', 'focus', 'inspect',
  'point', 'note', 'task', 'copy',
])

const STRING_VERBS = new Set(['type', 'say', 'done', 'open', 'note'])
const MAX_TYPE_CHARS = 4000
const MAX_ELEMENT_ID = 999

function cleanLine(raw) {
  let s = String(raw ?? '')
  s = s.replace(/[\u201c\u201d\u201e\u201f]/g, '"')
       .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
       .replace(/\uff0c/g, ',')
       .replace(/[\u00a0\u2007\u202f]/g, ' ')
  s = s.trim()
  if (!s) return ''
  // Code fences of three backticks or more are not commands.
  if (/^\x60{3,}/.test(s)) return ''
  // Bullets and numbering: "- click", "* click", "1. click", "1) click".
  s = s.replace(/^(?:[-*•]|\d+[.)])\s+/, '')
  // Wrapping backticks around the whole line.
  if (s.length >= 2 && s.startsWith('\x60') && s.endsWith('\x60')) s = s.slice(1, -1).trim()
  // Function-call style: click(10, 20) -> click 10, 20
  const call = s.match(/^([A-Za-z_]+)\((.*)\)\s*;?$/)
  if (call) s = call[1] + ' ' + call[2]
  return s
}

function splitTokens(rest) {
  return String(rest).trim().split(/[\s,]+/).filter(Boolean)
}

function readInts(tokens, n) {
  if (tokens.length < n) return null
  const out = []
  for (let i = 0; i < n; i++) {
    if (!NUM_RE.test(tokens[i])) return null
    const v = Number(tokens[i])
    if (!Number.isFinite(v)) return null
    out.push(Math.round(v))
  }
  return out
}

function inBounds(x, y, opts) {
  if (x < 0 || y < 0) return false
  if (opts.width != null && x >= opts.width) return false
  if (opts.height != null && y >= opts.height) return false
  return true
}

function unescapeText(s) {
  return s.replace(/\\(["'\\nrt])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c))
}

// Parse a quoted or bare text tail. Returns { text } or { error }.
function textTail(rest, { allowEmpty = false } = {}) {
  let s = String(rest ?? '').trim()
  if (s.startsWith(':')) s = s.slice(1).trim()
  if (!s) return allowEmpty ? { text: '' } : { error: 'missing text' }
  const q = s[0]
  if (q === '"' || q === "'") {
    if (s.length < 2 || s[s.length - 1] !== q) return { error: 'unterminated quoted string' }
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\') { i++; continue }
      if (s[i] === q) return { error: 'quoted text contains an unescaped quote' }
    }
    return { text: unescapeText(s.slice(1, -1)) }
  }
  if (s.includes('"') || s.includes("'")) return { error: 'quoted text contains an unquoted fragment' }
  return { text: s }
}

function lookupElement(elements, n) {
  if (!elements) return { error: 'no element table this turn; use coordinates' }
  let el
  if (typeof elements.get === 'function') el = elements.get(n)
  else if (typeof elements === 'object') el = elements[n]
  if (el == null || el === false) return { error: 'no element #' + n + ' in the table' }
  return { el }
}

export function parseKeyCombo(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  if (text.includes('+') && text.split('+').some((p) => !p.trim())) return null
  const parts = text.split(/\s*\+\s*|\s+/).filter(Boolean)
  if (!parts.length) return null
  const MOD = { cmd: 'Cmd', command: 'Cmd', meta: 'Cmd', win: 'Cmd', ctrl: 'Ctrl', control: 'Ctrl', shift: 'Shift', alt: 'Alt', option: 'Alt', opt: 'Alt' }
  const KEY = { return: 'Return', enter: 'Return', esc: 'Escape', escape: 'Escape', space: 'Space', spacebar: 'Space', tab: 'Tab', delete: 'Delete', backspace: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' }
  const mods = []
  const keys = []
  for (const part of parts) {
    const low = part.toLowerCase()
    if (MOD[low]) { const m = MOD[low]; if (!mods.includes(m)) mods.push(m); continue }
    if (KEY[low]) { keys.push(KEY[low]); continue }
    if (/^[a-z]$/i.test(part)) { keys.push(part.toUpperCase()); continue }
    if (/^\d$/.test(part)) { keys.push(part); continue }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) { keys.push(part); continue }
    return null
  }
  if (keys.length === 0 && mods.length === 1) return mods[0]
  if (keys.length !== 1) return null
  return [...mods, keys[0]].join('+')
}

export function parseLine(line, opts = {}) {
  const raw = cleanLine(line)
  if (!raw) return null
  if (raw.startsWith('#') || raw.startsWith('//')) return null
  const m = raw.match(/^([A-Za-z_]+)\b(.*)$/)
  if (!m) return null
  const word = m[1]
  const rest = m[2].trim()
  let verb = word.toLowerCase()
  verb = ALIASES[verb] || verb
  const proseLike = /^[A-Z]/.test(word)
  const bad = (reason) => ({ kind: 'rejected', raw, reason })
  const cmd = (v, args = {}) => ({ kind: 'command', verb: v, ...args, raw })

  if (!VERBS.has(verb)) return null

  // Element commands: press/click/type/focus/point #N.
  if (/^#\d+/.test(rest) && ['press', 'click', 'type', 'focus', 'point'].includes(verb)) {
    const em = rest.match(/^#(\d+)\s*(.*)$/)
    const n = Number(em[1])
    const tail = em[2].trim()
    if (!Number.isInteger(n) || n < 1 || n > MAX_ELEMENT_ID) return bad('invalid element id #' + em[1])
    const found = lookupElement(opts.elements, n)
    if (found.error) return bad(found.error)
    if (found.el && found.el.enabled === false) return bad('element #' + n + ' is disabled')
    if (verb === 'point') {
      let label = ''
      const lt = tail.startsWith(':') ? tail.slice(1).trim() : tail
      if (lt) {
        if (lt[0] !== '"' && lt[0] !== "'") return bad('point #N takes an optional quoted label')
        const t = textTail(lt)
        if (t.error) return bad('point #N takes an optional quoted label')
        label = t.text
      }
      return cmd('point', { element: found.el, el: n, label })
    }
    if (verb === 'focus') {
      if (tail) return bad('focus #N takes no options')
      return cmd('focus', { el: n, element: found.el })
    }
    if (verb === 'type') {
      const t = textTail(tail)
      if (t.error) return bad('type #N needs quoted text: ' + t.error)
      if (!t.text) return bad('type needs text')
      if (t.text.length > MAX_TYPE_CHARS) return bad('type text longer than ' + MAX_TYPE_CHARS + ' chars')
      return cmd('type', { el: n, element: found.el, text: t.text })
    }
    // press / click #N
    if (tail && verb === 'press') return bad('press #N takes no options')
    if (tail && verb === 'click') return bad('press #N takes no options; use coordinates for right or multiple clicks')
    if (verb === 'press') return cmd('press', { el: n, element: found.el })
    return cmd('click', { el: n, element: found.el })
  }
  if (/^#\d+/.test(rest) && ['move', 'scroll', 'inspect', 'wait'].includes(verb)) {
    return bad(verb + ' does not take an element reference; use coordinates')
  }
  if (verb === 'focus') return bad('focus needs #N (an element id from the table)')

  if (STRING_VERBS.has(verb)) {
    const t = textTail(rest, { allowEmpty: verb === 'done' || verb === 'say' || verb === 'note' })
    if (t.error) return proseLike && !rest.startsWith('"') && !rest.startsWith("'") ? null : bad(verb + ': ' + t.error)
    const text = t.text
    if (verb === 'type') {
      if (!text) return bad('type needs text')
      if (text.length > MAX_TYPE_CHARS) return bad('type text longer than ' + MAX_TYPE_CHARS + ' chars')
      return cmd('type', { text })
    }
    if (verb === 'open') {
      if (!text || text.length > 300) return bad('open needs an app, folder or link (1-300 printable chars)')
      return cmd('open', { text })
    }
    if (verb === 'done') return cmd('done', { summary: text })
    if (verb === 'say') { if (!text) return bad('say needs text'); return cmd('say', { text }) }
    return cmd('note', { text })
  }
  if (verb === 'task') {
    if (!rest) return bad('task needs an operation')
    return cmd('task', { text: rest })
  }

  const tokens = splitTokens(rest)

  if (verb === 'move') {
    const pt = readInts(tokens, 2)
    if (!pt) return proseLike ? null : bad('move needs X Y')
    if (tokens.length !== 2) return bad('move takes exactly X Y')
    if (!inBounds(pt[0], pt[1], opts)) return bad('point ' + pt[0] + ',' + pt[1] + ' outside screenshot')
    return cmd('move', { x: pt[0], y: pt[1] })
  }
  if (verb === 'double' || verb === 'click' || verb === 'rightclick') {
    if (verb === 'rightclick' && tokens.length === 2) {
      const pt = readInts(tokens, 2)
      if (!pt) return bad('click needs X Y')
      if (!inBounds(pt[0], pt[1], opts)) return bad('point ' + pt[0] + ',' + pt[1] + ' outside screenshot')
      return cmd('click', { x: pt[0], y: pt[1], button: 'right', count: 1 })
    }
    const pt = readInts(tokens, 2)
    if (!pt) return proseLike ? null : bad(verb + ' needs X Y')
    if (!inBounds(pt[0], pt[1], opts)) return bad('point ' + pt[0] + ',' + pt[1] + ' outside screenshot')
    if (verb === 'double') {
      if (tokens.length !== 2) return bad('double takes exactly X Y')
      return cmd('click', { x: pt[0], y: pt[1], button: 'left', count: 2 })
    }
    let button = verb === 'rightclick' ? 'right' : 'left'
    let count = 1
    for (const t of tokens.slice(2)) {
      const low = t.toLowerCase()
      if (low === 'left' || low === 'right' || low === 'middle') { button = low; continue }
      if (/^x[1-3]$/.test(low)) { count = Number(low[1]); continue }
      return bad('unknown click option ' + JSON.stringify(t))
    }
    return cmd('click', { x: pt[0], y: pt[1], button, count })
  }
  if (verb === 'drag') {
    const v = readInts(tokens, 4)
    if (!v) return proseLike ? null : bad('drag needs X1 Y1 X2 Y2')
    if (tokens.length !== 4) return bad('drag takes exactly X1 Y1 X2 Y2')
    if (!inBounds(v[0], v[1], opts) || !inBounds(v[2], v[3], opts)) return bad('drag point outside screenshot')
    return cmd('drag', { x1: v[0], y1: v[1], x2: v[2], y2: v[3] })
  }
  if (verb === 'scroll') {
    const v = readInts(tokens, 4)
    if (!v) return proseLike ? null : bad('scroll needs X Y DX DY')
    if (tokens.length !== 4) return bad('scroll takes exactly X Y DX DY')
    if (!inBounds(v[0], v[1], opts)) return bad('scroll point outside screenshot')
    return cmd('scroll', { x: v[0], y: v[1], dx: v[2], dy: v[3] })
  }
  if (verb === 'press') {
    if (!rest) return bad('press needs a key')
    const key = parseKeyCombo(rest)
    if (!key) return bad('press needs one key combo: press cmd+t')
    return cmd('press', { key })
  }
  if (verb === 'hold' || verb === 'release') {
    const mm = rest.match(/^mouse(?:\s+(left|right|middle))?$/i)
    if (mm) return cmd(verb, { what: 'mouse', button: (mm[1] || 'left').toLowerCase() })
    const key = parseKeyCombo(rest)
    if (!key) return bad(verb + ' needs a key or "mouse"')
    return cmd(verb, { key })
  }
  if (verb === 'wait') {
    if (tokens.length !== 1 || !/^\d+$/.test(tokens[0])) return bad('wait needs MS (non-negative integer)')
    const ms = Number(tokens[0])
    if (ms > 600000) return bad('wait is limited to 600000 ms')
    return cmd('wait', { ms })
  }
  if (verb === 'inspect') {
    const v = readInts(tokens, 4)
    if (!v || tokens.length !== 4) return bad('inspect needs X Y W H')
    if (v[2] <= 0 || v[3] <= 0) return bad('inspect W H must be positive')
    if (!inBounds(v[0], v[1], opts)) return bad('inspect rectangle outside screenshot')
    if (opts.width != null && v[0] + v[2] > opts.width) return bad('inspect rectangle outside screenshot')
    if (opts.height != null && v[1] + v[3] > opts.height) return bad('inspect rectangle outside screenshot')
    return cmd('inspect', { x: v[0], y: v[1], w: v[2], h: v[3] })
  }
  if (verb === 'point') {
    if (/^#\d+/.test(rest)) return bad('point needs an element table this turn')
    const v = readInts(tokens, 2)
    if (!v) return proseLike ? null : bad('point needs X Y "label"')
    if (!inBounds(v[0], v[1], opts)) return bad('point ' + v[0] + ',' + v[1] + ' outside screenshot')
    const pm = rest.match(/^(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)(.*)$/s)
    const tail = pm ? pm[3].trim() : ''
    const lt = tail.startsWith(':') ? tail.slice(1).trim() : tail
    if (!lt) return cmd('point', { x: v[0], y: v[1], label: '' })
    if (lt[0] !== '"' && lt[0] !== "'") return bad('point X Y takes an optional quoted label')
    const t = textTail(lt)
    if (t.error) return bad('point X Y takes an optional quoted label')
    return cmd('point', { x: v[0], y: v[1], label: t.text })
  }
  if (verb === 'copy') {
    const v = readInts(tokens, 4)
    if (!v || tokens.length !== 4) return bad('copy needs X Y W H')
    if (v[2] <= 0 || v[3] <= 0) return bad('copy W H must be positive')
    if (!inBounds(v[0], v[1], opts)) return bad('copy rectangle outside screenshot')
    if (opts.width != null && v[0] + v[2] > opts.width) return bad('copy rectangle outside screenshot')
    if (opts.height != null && v[1] + v[3] > opts.height) return bad('copy rectangle outside screenshot')
    return cmd('copy', { x: v[0], y: v[1], w: v[2], h: v[3] })
  }
  return null
}