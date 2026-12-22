// OpenAI-compatible streaming chat completion adapter for the standalone
// daemon (the DSH host uses ctx.llm.stream instead). Yields content deltas.
//
// Implements the SSE event framing properly: lines end with LF, CRLF or CR;
// an event ends at a blank line; multiple data: lines are joined with LF;
// comments and id:/retry: fields are ignored; malformed, error and truncated
// events raise instead of being silently dropped.

export class SseDecoder {
  constructor() {
    this.line = ''
    this.pendingCR = false
    this.data = []
    this.event = ''
  }

  _dispatch(out) {
    const data = this.data.join('\n')
    const ev = this.event
    this.data = []
    this.event = ''
    if (data.length) out.push({ event: ev || 'message', data })
  }

  _line(line, out) {
    if (line === '') { this._dispatch(out); return }
    if (line.startsWith(':')) return
    const i = line.indexOf(':')
    const field = i < 0 ? line : line.slice(0, i)
    let value = i < 0 ? '' : line.slice(i + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.event = value
    // id and retry are not needed for a one-shot completion
  }

  feed(chunk) {
    const out = []
    for (const ch of String(chunk ?? '')) {
      if (ch === '\n') {
        if (this.pendingCR) { this.pendingCR = false; continue }
        this._line(this.line, out); this.line = ''
      } else if (ch === '\r') {
        this._line(this.line, out); this.line = ''; this.pendingCR = true
      } else {
        this.pendingCR = false
        this.line += ch
      }
    }
    return out
  }

  end() {
    const out = []
    if (this.line !== '') { this._line(this.line, out); this.line = '' }
    this.pendingCR = false
    // Tolerate a final event without its terminating blank line.
    this._dispatch(out)
    return out
  }
}

function interpret(ev) {
  const data = ev.data
  if (data === '[DONE]') return { done: true }
  let obj
  try { obj = JSON.parse(data) } catch {
    if (ev.event === 'error') {
      const e = new Error('model stream error: ' + data.slice(0, 300))
      e.event = ev.event
      throw e
    }
    throw new Error('model stream error: malformed SSE event: ' + data.slice(0, 200))
  }
  if (obj && obj.error) {
    const message = typeof obj.error === 'string' ? obj.error : (obj.error.message || JSON.stringify(obj.error))
    throw new Error('model stream error: ' + message)
  }
  const content = obj?.choices?.[0]?.delta?.content
  if (typeof content === 'string' && content.length > 0) return { content }
  return null
}

export async function* streamChatCompletion({
  baseUrl, apiKey, model, messages,
  maxTokens, temperature, reasoningEffort,
  signal, fetchImpl = globalThis.fetch, extra = null,
} = {}) {
  if (!baseUrl) throw new TypeError('streamChatCompletion: baseUrl is required')
  if (!model) throw new TypeError('streamChatCompletion: model is required')
  if (typeof fetchImpl !== 'function') throw new TypeError('streamChatCompletion: fetch is unavailable')
  const url = String(baseUrl).replace(/\/+$/, '') + '/chat/completions'
  const body = { model, messages, stream: true }
  if (maxTokens != null) body.max_tokens = maxTokens
  if (temperature != null) body.temperature = temperature
  if (reasoningEffort != null) body.reasoning_effort = reasoningEffort
  if (extra && typeof extra === 'object') Object.assign(body, extra)
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.text()).slice(0, 300) } catch {}
    const err = new Error('model stream failed: HTTP ' + res.status + (detail ? ' ' + detail : ''))
    err.status = res.status
    throw err
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    throw new Error('model stream failed: response has no readable body')
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const sse = new SseDecoder()
  const abortError = () => {
    const e = new Error('This operation was aborted')
    e.name = 'AbortError'
    return e
  }
  try {
    for (;;) {
      if (signal?.aborted) throw abortError()
      const { done, value } = await reader.read()
      if (signal?.aborted) throw abortError()
      const events = sse.feed(decoder.decode(value || new Uint8Array(), { stream: !done }))
      for (const ev of events) {
        const r = interpret(ev)
        if (r?.done) return
        if (r?.content) yield r.content
      }
      if (done) {
        if (signal?.aborted) throw abortError()
        for (const ev of sse.end()) {
          const r = interpret(ev)
          if (r?.done) return
          if (r?.content) yield r.content
        }
        return
      }
    }
  } finally {
    try { reader.releaseLock?.() } catch {}
  }
}
