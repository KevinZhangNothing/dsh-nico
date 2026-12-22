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
async function collect(baseUrl, body) {
  const out = []
  for await (const c of streamChatCompletion({ baseUrl, model: 'm', messages: [] })) out.push(c)
  return out.join('')
}
function serveText(payload) {
  return (req, res) => {
    req.resume()
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(payload) })
  }
}

test('standard SSE multi-line data fields are joined with LF', { timeout: 3000 }, async () => {
  await withServer(serveText('data: {"choices":[{"delta":\ndata: {"content":"multi"}}]}\n\nevent: message\ndata: {"choices":[{"delta":{"content":"\\nline"}}]}\n\n'), async (baseUrl) => {
    assert.equal(await collect(baseUrl), 'multi\nline')
  })
})

test('CR-only and CRLF line endings both work', { timeout: 3000 }, async () => {
  await withServer(serveText('data: {"choices":[{"delta":{"content":"a"}}]}\r\rid: 7\rdata: {"choices":[{"delta":{"content":"b"}}]}\r\rdata: [DONE]\r\r'), async (baseUrl) => {
    assert.equal(await collect(baseUrl), 'ab')
  })
})

test('an event: error with non-JSON data raises instead of being dropped', { timeout: 3000 }, async () => {
  await withServer(serveText('event: error\ndata: upstream overloaded\n\n'), async (baseUrl) => {
    await assert.rejects(() => collect(baseUrl), /overloaded/)
  })
})

test('a JSON data frame truncated by EOF raises', { timeout: 3000 }, async () => {
  await withServer(serveText('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"choices":'), async (baseUrl) => {
    await assert.rejects(() => collect(baseUrl), /malformed SSE event/)
  })
})

test('a normal stream ending without [DONE] still yields its content', { timeout: 3000 }, async () => {
  await withServer(serveText('data: {"choices":[{"delta":{"content":"done-without-marker"}}]}\n\n'), async (baseUrl) => {
    assert.equal(await collect(baseUrl), 'done-without-marker')
  })
})

test('comments, id and retry fields are ignored', { timeout: 3000 }, async () => {
  await withServer(serveText(': keep-alive\nretry: 5000\nid: 1\ndata: {"choices":[{"delta":{"content":"x"}}]}\n\n'), async (baseUrl) => {
    assert.equal(await collect(baseUrl), 'x')
  })
})
