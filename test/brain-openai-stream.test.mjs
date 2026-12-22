import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { streamChatCompletion } from '../lib/brain/openai-stream.mjs'

async function withServer(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try { return await fn('http://127.0.0.1:' + port + '/v1') } finally {
    await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.() })
  }
}

test('streams content deltas from an OpenAI-compatible SSE endpoint', { timeout: 3000 }, async () => {
  let got = null
  await withServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      got = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n')
      res.write('data: {"choices":[{"delta":{"con')
      setTimeout(() => res.write('tent":"cli"}}]}\r\n\r\n'), 5)
      setTimeout(() => res.write('data: {"choices":[{"delta":{"content":"ck 1 1\\n"}}]}\n\n'), 10)
      setTimeout(() => { res.write('data: [DONE]\n\n'); res.end() }, 15)
    })
  }, async (baseUrl) => {
    const out = []
    for await (const chunk of streamChatCompletion({ baseUrl, apiKey: 'k-test', model: 'm1', messages: [{ role: 'user', content: 'hi' }], maxTokens: 64, reasoningEffort: 'off' })) out.push(chunk)
    assert.equal(out.join(''), 'click 1 1\n')
    assert.equal(got.url, '/v1/chat/completions')
    assert.equal(got.auth, 'Bearer k-test')
    assert.equal(got.body.model, 'm1')
    assert.equal(got.body.stream, true)
    assert.equal(got.body.max_tokens, 64)
    assert.equal(got.body.reasoning_effort, 'off')
  })
})

test('non-2xx responses throw with the status', { timeout: 3000 }, async () => {
  await withServer((req, res) => { res.writeHead(502); res.end('bad gateway') }, async (baseUrl) => {
    await assert.rejects(async () => {
      for await (const _ of streamChatCompletion({ baseUrl, model: 'm1', messages: [] })) {}
    }, (e) => e.status === 502 && /HTTP 502/.test(e.message))
  })
})

test('in-stream error events throw and provider-sent reasoning is ignored', { timeout: 3000 }, async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"reasoning_content":"secret thinking"}}]}\n\n')
    res.write('data: {"error":{"message":"overloaded"}}\n\n')
    res.end()
  }, async (baseUrl) => {
    const out = []
    await assert.rejects(async () => {
      for await (const c of streamChatCompletion({ baseUrl, model: 'm1', messages: [] })) out.push(c)
    }, /overloaded/)
    assert.deepEqual(out, [])
  })
})

test('the abort signal cancels a hanging stream', { timeout: 3000 }, async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n')
    // never end
  }, async (baseUrl) => {
    const ac = new AbortController()
    const it = streamChatCompletion({ baseUrl, model: 'm1', messages: [], signal: ac.signal })
    const first = await it[Symbol.asyncIterator]().next()
    assert.equal(first.value, 'a')
    ac.abort()
    let threw = false
    try { await it[Symbol.asyncIterator]().next() } catch (e) { threw = true }
    assert.equal(threw, true)
  })
})