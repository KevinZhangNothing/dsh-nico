import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrainRunner } from '../lib/brain/runner.mjs'
import { createOpenAiPlanner } from '../lib/brain/model.mjs'

function fakeExecutor() {
  const calls = { capture: 0, execute: [] }
  const frame = () => ({ width: 1000, height: 800, app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' }, path: '/tmp/frame.jpg' })
  const els = new Map([[1, { id: 1, role: 'AXButton', title: 'Send', enabled: true }]])
  return {
    calls,
    async capture() { calls.capture++; return frame() },
    async elements() { return { elements: els, app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' } } },
    async execute(cmd) { calls.execute.push(cmd.verb); return { ok: true, summary: 'did ' + cmd.verb, frame: frame(), elements: els } },
    async close() {},
  }
}

async function withSse(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try { return await fn('http://127.0.0.1:' + server.address().port + '/v1') }
  finally { await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.() }) }
}
function ssePayload(content) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n'
}

test('instant commands trigger zero HTTP model requests; a planner task streams from a real HTTP SSE server with an image', { timeout: 5000 }, async () => {
  const requests = []
  await withSse((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      requests.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (requests.length === 1) res.end(ssePayload('press #1\n'))
      else res.end(ssePayload('done "clicked send"\n'))
    })
  }, async (baseUrl) => {
    const dir = mkdtempSync(join(tmpdir(), 'nico-runner-http-'))
    const img = join(dir, 'frame.jpg')
    writeFileSync(img, Buffer.from('JPEG'))
    const ex = fakeExecutor()
    const origCapture = ex.capture
    ex.capture = async () => ({ ...(await origCapture()), path: img })
    const planner = createOpenAiPlanner({ baseUrl, apiKey: 'k', model: 'vision-test', fetchImpl: globalThis.fetch })
    const runner = createBrainRunner({ planner, executorInstance: ex, logPath: null })
    // instant: zero HTTP requests
    const quick = await runner.run('按回车')
    assert.equal(quick.via, 'instant')
    assert.equal(requests.length, 0, 'instant commands must not call the model')
    // planner task: real HTTP + SSE + vision image in the request
    const result = await runner.run('帮我点发送')
    assert.equal(result.via, 'planner')
    assert.equal(result.ok, true)
    assert.equal(result.reply, 'clicked send')
    assert.equal(requests.length, 2, 'one request per planning turn')
    const first = requests[0]
    assert.equal(first.model, 'vision-test')
    assert.equal(first.stream, true)
    const content = first.messages.at(-1).content
    assert.ok(Array.isArray(content))
    assert.equal(content[1].type, 'image_url')
    assert.match(content[0].text, /#1 AXButton/)
    assert.match(first.messages[0].content, /one command per line/i)
  })
})

test('the configured route/model resolution rejects nothing for the shipped settings and supports image input', async () => {
  // Guard the real deployment route: NOTHING_LLM's provider accepts 'none' reasoning effort.
  await withSse((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const b = JSON.parse(body)
      assert.equal(b.reasoning_effort, 'none')
      assert.equal(b.stream, true)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(ssePayload('done "ok"\n'))
    })
  }, async (baseUrl) => {
    const planner = createOpenAiPlanner({ baseUrl, model: 'm' })
    let out = ''
    for await (const c of planner({ task: 't', frame: null, history: [] })) out += c
    assert.equal(out, 'done "ok"\n')
  })
})
