// Fast model risk classifier used by the safety gate. One short completion,
// JSON-only answer, hard timeout; ANY failure falls back to the local
// heuristic so safety never depends on the model being reachable.
import { heuristicGate } from './gate.mjs'

export const RISK_SYSTEM_PROMPT = [
  'You are a safety classifier for a computer-operating voice assistant.',
  'Given ONE command about to run on the user Mac and the spoken request, decide:',
  '  allow   - ordinary UI actions the user asked for: clicking, scrolling, navigating, typing ordinary text,',
  '            saving a document (Cmd+S), returning/pressing Enter, opening an app, selecting text.',
  '  confirm - externally visible or destructive actions: sending messages/emails/posts, deleting data, payments,',
  '            sharing, quitting apps, typing passwords/credentials/secrets, or anything clearly beyond the request.',
  '  deny    - completely unrelated to the request or impossible to justify.',
  'When in doubt between allow and confirm, choose confirm. Answer with JSON only, no prose:',
  '{\"verdict\":\"allow\"|\"confirm\"|\"deny\",\"reason\":\"short reason\"}',
].join('\n')

export function parseRiskAnswer(text) {
  const s = String(text ?? '')
  const m = s.match(/\{[\s\S]*?\}/)
  if (!m) return null
  try {
    const o = JSON.parse(m[0])
    if (!o || !['allow', 'confirm', 'deny'].includes(o.verdict)) return null
    return { verdict: o.verdict, reason: typeof o.reason === 'string' ? o.reason.slice(0, 200) : '' }
  } catch { return null }
}

export function createRiskDeciderModel({ complete, timeoutMs = 2500, fallback = heuristicGate, systemPrompt = RISK_SYSTEM_PROMPT } = {}) {
  if (typeof complete !== 'function') throw new TypeError('createRiskDeciderModel: complete must be a function')
  return async function decide(cmd, ctx = {}) {
    const user = 'User request: ' + String(ctx.task ?? '') + '\nCommand: ' + JSON.stringify({ verb: cmd?.verb, key: cmd?.key, text: cmd?.text, el: cmd?.el, x: cmd?.x, y: cmd?.y }) +
      '\nFront app: ' + JSON.stringify(ctx.app ?? ctx.frame?.app ?? null)
    let timer
    try {
      const answer = await Promise.race([
        Promise.resolve().then(() => complete({ system: systemPrompt, user, signal: ctx.signal })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('decider timeout')), timeoutMs); timer.unref?.() }),
      ])
      const parsed = parseRiskAnswer(typeof answer === 'string' ? answer : answer?.text)
      if (parsed) return parsed
    } catch {}
    finally { if (timer) clearTimeout(timer) }
    try { return typeof fallback === 'function' ? await fallback(cmd, ctx) : { verdict: 'confirm', reason: 'decider unavailable' } } catch { return { verdict: 'confirm', reason: 'decider fallback failed' } }
  }
}