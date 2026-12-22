// Fast judgment helpers for the brain: is this utterance addressed to Nico?
// is the task finished? is this action risky? Each is a pure, local
// heuristic by default; a small fast model can be layered in by callers
// through createDecider({ decide }).

const QUESTION_TO_OTHER = /(你们|大家|我们|他|她|他们|老师|老板|麻烦把|能不能把|^(你|您))/

export function addressedHeuristic(text, { hasHotkey = true } = {}) {
  const t = String(text ?? '').trim()
  if (!hasHotkey) return { addressed: false, confidence: 'low', reason: 'no direct trigger' }
  if (!t) return { addressed: false, confidence: 'low', reason: 'empty' }
  // Push-to-talk makes the addressee explicit: everything said on a release
  // is for Nico unless it is plainly a remark about someone else.
  if (QUESTION_TO_OTHER.test(t) && /[吗呢？?]$/.test(t)) return { addressed: false, confidence: 'low', reason: 'seems addressed to someone else' }
  return { addressed: true, confidence: 'high', reason: 'push-to-talk release' }
}

export function completeHeuristic(result, history = []) {
  if (!result) return { done: false, reason: 'no result' }
  if (result.reason === 'done') return { done: true, reason: 'planner said done' }
  if (result.reason === 'max-turns' || result.reason === 'no-progress' || result.reason === 'error' || result.reason === 'aborted') {
    return { done: false, reason: result.reason }
  }
  if (Array.isArray(result.commands) && result.commands.some((c) => c.verb === 'done')) return { done: true, reason: 'done command present' }
  return { done: false, reason: 'not finished' }
}

export function createDecider({ addressed, complete, completeModel } = {}) {
  const add = typeof addressed === 'function' ? addressed : (t, ctx) => addressedHeuristic(t, ctx)
  const done = typeof complete === 'function' ? complete : (completeModel ? async (result, history) => {
    // Ask the fast model only when the planner ended without an explicit done.
    if (result?.reason === 'done') return { done: true, reason: 'planner said done' }
    if (!result?.reason || ['error', 'aborted'].includes(result.reason)) return completeHeuristic(result, history)
    try {
      const answer = await completeModel({
        system: 'Decide whether the computer task is complete. Answer JSON only: {"done":true|false,"reason":"short"}',
        user: 'Task: ' + (result?.task || history?.find?.((h) => h.role === 'user')?.text || '') + '\nPlanner result reason: ' + result.reason + '\nLast commands: ' + JSON.stringify((result.commands || []).slice(-4).map((c) => ({ verb: c.verb, status: c.status }))),
      })
      const m = String(answer || '').match(/\{[\s\S]*?\}/)
      if (m) { const o = JSON.parse(m[0]); if (typeof o.done === 'boolean') return { done: o.done, reason: String(o.reason || 'model') } }
    } catch {}
    return completeHeuristic(result, history)
  } : completeHeuristic)
  return {
    async isAddressed(text, ctx) {
      try {
        const r = await add(text, ctx)
        if (r && typeof r === 'object' && typeof r.addressed === 'boolean') return r
      } catch {}
      return addressedHeuristic(text, ctx)
    },
    async isComplete(result, history) {
      try {
        const r = await done(result, history)
        if (r && typeof r === 'object' && typeof r.done === 'boolean') return r
      } catch {}
      return completeHeuristic(result, history)
    },
  }
}