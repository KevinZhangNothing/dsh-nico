import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { streamChatCompletion } from '../lib/brain/openai-stream.mjs'
import { buildPlannerMessages } from '../lib/brain/prompt.mjs'
import { runTask } from '../lib/brain/loop.mjs'

test('end to end: SSE -> line parser -> executor before the model finishes, then next turn sees the result', { timeout: 4000 }, async () => {
  let clickedResolve
  const clicked = new Promise((r) => { clickedResolve = r })
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      const parsed = JSON.parse(body)
      requests.push(parsed)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (content) => res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
      if (requests.length === 1) {
        send('click 10 10\n')
        await clicked                                   // only the executor can resolve this
        send('done "clicked the target"\n')
        res.write('data: [DONE]\n\n')
        res.end()
      } else {
        send('done "unexpected second HTTP request"\n')
        res.write('data: [DONE]\n\n')
        res.end()
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  try {
    const frame = { width: 800, height: 600, t: 1 }
    const result = await runTask({
      task: 'click the target', frame,
      plan: ({ task, frame: f, history, signal }) => streamChatCompletion({
        baseUrl, model: 'm', messages: buildPlannerMessages({ task, frame: f, history }), signal,
      }),
      execute: async (cmd) => {
        assert.equal(cmd.verb, 'click'); assert.equal(cmd.x, 10); assert.equal(cmd.y, 10)
        clickedResolve()
        return { ok: true, summary: 'clicked', frame: { width: 800, height: 600, t: 2 } }
      },
    })
    assert.equal(result.ok, true, JSON.stringify(result.error || result.reason))
    assert.equal(result.reason, 'done')
    assert.equal(result.summary, 'clicked the target')
    assert.equal(result.turns, 1)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].stream, true)
    assert.match(JSON.stringify(requests[0].messages), /click the target/)
  } finally {
    await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.() })
  }
})
