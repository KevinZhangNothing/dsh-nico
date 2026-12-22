// Safety gate seam for the brain. The default gate is a local heuristic;
// a decision model can be plugged in via createGate({ decide }). Errors and
// unknown verdicts fail closed (deny).

const SECRETS = /(password|密码|验证码|校验码|付款|支付|转账|汇款|信用卡|卡号|安全码|secret|token|passcode|pin\b)/i
// Visible "commit" actions on buttons/menu items (checked against the element
// title/description when the planner used #N, or the raw command text).
const COMMIT_TARGET = /(发送|发出|提交|发布|删除|移除|付款|支付|购买|下单|转账|确认发送)|(?:^|[^a-z])(send|submit|publish|delete|pay|buy|post)(?:[^a-z]|$)/i
const SEND_TASK = /(发送|发出|发邮件|发消息|发给|提交|发布|付款|支付|转账|下单|购买|\b(send|submit|publish|pay|buy|transfer|delete|post|email)\b)/i

export function heuristicGate(cmd, ctx = {}) {
  const verb = cmd?.verb
  if (verb === 'type') {
    const t = String(cmd.text ?? '')
    if (SECRETS.test(t)) return { verdict: 'confirm', reason: '输入内容可能包含敏感信息' }
    return { verdict: 'allow', reason: 'default' }
  }
  // A click/press whose target looks like a commit button, or a Return in a
  // task that asks to send/submit/pay: always confirm, regardless of what a
  // model classifier says. Deterministic safety floor.
  const elText = [cmd?.element?.title, cmd?.element?.description, cmd?.element?.value, cmd?.raw].filter(Boolean).join(' ')
  if ((verb === 'click' || verb === 'press') && elText && COMMIT_TARGET.test(elText) && SEND_TASK.test(String(ctx?.task ?? ''))) {
    return { verdict: 'confirm', reason: '可能是发送/提交/付款类操作，需要确认' }
  }
  if (verb === 'press') {
    const k = String(cmd.key ?? '').toLowerCase().replace(/\s+/g, '')
    if (k === 'cmd+q' || k === 'command+q' || k === 'cmd+alt+escape' || k === 'cmd+option+escape') {
      return { verdict: 'confirm', reason: '退出或强制退出应用的快捷键' }
    }
    if (k === 'return' && SEND_TASK.test(String(ctx?.task ?? ''))) {
      return { verdict: 'confirm', reason: '发送/提交类任务里按回车，需要确认' }
    }
    return { verdict: 'allow', reason: 'default' }
  }
  return { verdict: 'allow', reason: 'default' }
}

const RANK = { allow: 0, confirm: 1, deny: 2 }
// Take the stricter of two verdicts; a local confirm/deny can never be
// overridden to allow by a model's answer.
export function stricterGate(local, decided) {
  if (!local || !decided) return { verdict: 'deny', reason: (local || decided || {}).reason || 'missing verdict' }
  const a = local.verdict, b = decided.verdict
  const v = (RANK[a] ?? 2) >= (RANK[b] ?? 2) ? local : decided
  return { verdict: v.verdict, reason: v.reason || '' }
}

export function createGate({ decide } = {}) {
  const fn = typeof decide === 'function' ? decide : heuristicGate
  return {
    async assess(cmd, ctx) {
      let local
      try { local = heuristicGate(cmd, ctx) } catch { local = { verdict: 'deny', reason: 'local gate error' } }
      let r
      try {
        r = await fn(cmd, ctx)
      } catch (e) {
        // Fail closed: an injected decision that throws is never treated as allow.
        // (The production risk decider never throws: createRiskDeciderModel
        // catches model errors/timeouts and falls back to the local heuristic.)
        return { verdict: 'deny', reason: 'gate error: ' + (e?.message || e) }
      }
      if (!r || typeof r !== 'object' || !['allow', 'confirm', 'deny'].includes(r.verdict)) {
        return { verdict: 'deny', reason: 'gate returned an unknown verdict' }
      }
      if (decide && decide !== heuristicGate) return stricterGate(local, { verdict: r.verdict, reason: typeof r.reason === 'string' ? r.reason : '' })
      return { verdict: r.verdict, reason: typeof r.reason === 'string' ? r.reason : '' }
    },
  }
}