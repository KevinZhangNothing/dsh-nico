// Offline tools over the six-clock JSONL logs written by runTask:
// replay prints a readable clock table; bench summarizes durations per verb.
// Pure Node, host-free, usable from the CLI and tests.
import { readFileSync, existsSync } from 'node:fs'

export function readLogs(path) {
  if (!path || !existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l) } catch { return null }
  }).filter(Boolean)
}

const CLOCK_FIELDS = ['observed', 'lineStart', 'lineDone', 'queued', 'gateStart', 'gateDone', 'dispatch', 'settled']

export function clockRow(cmd) {
  return CLOCK_FIELDS.map((k) => (cmd[k] == null ? '-' : String(Math.round(Number(cmd[k]))))).join('\t')
}

export function formatReplay(entry) {
  const out = []
  out.push('task: ' + entry.task)
  out.push('  ok=' + entry.ok + ' reason=' + entry.reason + ' turns=' + entry.turns + ' elapsedMs=' + Math.round(entry.elapsedMs ?? 0))
  out.push('  #\tverb\tstatus\t' + CLOCK_FIELDS.join('\t'))
  for (const c of Array.isArray(entry.commands) ? entry.commands : []) {
    out.push('  ' + c.index + '\t' + c.verb + '\t' + (c.status ?? '') + '\t' + clockRow(c) + '\t' + (c.summary ? '  ' + String(c.summary).slice(0, 60) : ''))
  }
  if (entry.spoken?.length) out.push('  said: ' + entry.spoken.map((s) => JSON.stringify(s)).join(' '))
  if (entry.notes?.length) out.push('  notes: ' + entry.notes.map((s) => JSON.stringify(s)).join(' '))
  return out.join('\n')
}

export function replayEntries(logs, selector) {
  const list = logs.filter((e) => e && Array.isArray(e.commands))
  if (!selector) return list
  const idx = Number(selector)
  if (Number.isInteger(idx) && idx >= 1 && idx <= list.length) return [list[idx - 1]]
  // textual selector matches task text exactly
  return list.filter((e) => e.task === selector)
}

export function summarizeBench(logs) {
  const perVerb = {}
  const tasks = []
  let firstLineBeforeEnd = 0
  for (const e of logs) {
    if (!e) continue
    tasks.push({ task: e.task, ok: !!e.ok, reason: e.reason, turns: e.turns, elapsedMs: e.elapsedMs })
    const cmds = Array.isArray(e.commands) ? e.commands.filter((c) => c && typeof c === 'object') : []
    for (const c of cmds) {
      const v = perVerb[c.verb] || (perVerb[c.verb] = { n: 0, ok: 0, denied: 0, confirmRequired: 0, avgDispatch: 0, _d: [] })
      v.n++
      if (c.status === 'ok') v.ok++
      if (c.status === 'denied') v.denied++
      if (c.status === 'confirm-required') v.confirmRequired++
      if (c.lineDone != null && c.dispatch != null) v._d.push(Math.max(0, c.dispatch - c.lineDone))
    }
    // Is the first dispatch of a task before the last command's lineDone? A rough
    // proxy for "first action overlapped the model stream".
    const physical = cmds.filter((c) => c.dispatch != null)
    const allDone = cmds.map((c) => c.lineDone).filter((x) => x != null)
    if (physical.length && allDone.length && Math.min(...physical.map((c) => c.dispatch)) <= Math.max(...allDone)) firstLineBeforeEnd++
  }
  for (const v of Object.values(perVerb)) {
    v.avgDispatch = v._d.length ? Math.round(v._d.reduce((a, b) => a + b, 0) / v._d.length) : null
    delete v._d
  }
  return {
    runs: logs.length,
    ok: tasks.filter((t) => t.ok).length,
    avgElapsedMs: tasks.length ? Math.round(tasks.reduce((a, t) => a + (Number(t.elapsedMs) || 0), 0) / tasks.length) : 0,
    firstLineBeforeEnd,
    perVerb,
    tasks,
  }
}

export function benchReport(logs) {
  const s = summarizeBench(logs)
  const out = ['runs: ' + s.runs + '  ok: ' + s.ok + '  avgElapsedMs: ' + s.avgElapsedMs + '  firstActionWhileStreaming: ' + s.firstLineBeforeEnd]
  out.push('verb\tn\tok\tdenied\tconfirm\tavgLineToDispatchMs')
  for (const [verb, v] of Object.entries(s.perVerb).sort((a, b) => b[1].n - a[1].n)) {
    out.push([verb, v.n, v.ok, v.denied, v.confirmRequired, v.avgDispatch ?? '-'].join('\t'))
  }
  return out.join('\n')
}