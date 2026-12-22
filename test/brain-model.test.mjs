import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRouteSettings, readCredential, readEndpointFromProfiles, createOpenAiPlanner, createHostPlanner, createPlannerForRoute } from '../lib/brain/model.mjs'

test('route settings, credentials and profile endpoints are read from files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-model-test-'))
  const settings = join(dir, 'settings.json')
  writeFileSync(settings, JSON.stringify({ reasoning: { provider: 'nothing-llm', model: 'qwen3.8-27b' } }))
  assert.deepEqual(readRouteSettings(settings), { provider: 'nothing-llm', model: 'qwen3.8-27b' })

  const creds = join(dir, 'creds.yaml')
  writeFileSync(creds, 'refs:\n  NOTHING_LLM_API_KEY: secret-value\nother: x\n')
  assert.equal(readCredential('NOTHING_LLM_API_KEY', creds), 'secret-value')
  assert.equal(readCredential('MISSING_KEY', creds), null)

  const profiles = join(dir, 'profiles')
  mkdirSync(join(profiles, 'desktop'), { recursive: true })
  writeFileSync(join(profiles, 'desktop', 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      nothing-llm:',
    '        apiKeyEnv: DSH_LARK_NOTHING_LLM_API_KEY',
    '        baseURL: http://127.0.0.1:9999/v1',
    '      other:',
    '        baseUrl: http://other.invalid/v1',
    '      unrelated:',
    '        model: x',
  ].join('\n'))
  const ep = readEndpointFromProfiles('nothing-llm', profiles)
  assert.equal(ep.baseUrl, 'http://127.0.0.1:9999/v1')
  assert.equal(ep.apiKeyEnv, 'DSH_LARK_NOTHING_LLM_API_KEY')
  assert.equal(readEndpointFromProfiles('missing', profiles), null)
})

test('OpenAI planner sends the planner prompt plus a data-URL image and yields text deltas', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-model-test-'))
  const img = join(dir, 'frame.jpg')
  writeFileSync(img, Buffer.from('JPEGDATA'))
  let captured = null
  const sse = (content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'
  const fakeFetch = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) }
    const enc = new TextEncoder()
    const parts = [sse('click 10 '), sse('10\n'), 'data: [DONE]\n\n']
    let i = 0
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => i < parts.length ? { done: false, value: enc.encode(parts[i++]) } : { done: true }, releaseLock() {} }) } }
  }
  const plan = createOpenAiPlanner({ baseUrl: 'http://x.local/v1', apiKey: 'k', model: 'vision-1', fetchImpl: fakeFetch })
  let text = ''
  for await (const chunk of plan({ task: 'click the button', frame: { width: 800, height: 600, path: img }, elements: [{ id: 1, role: 'AXButton', title: 'OK', frame: { x: 1, y: 2, w: 30, h: 20 } }], history: [] })) text += chunk
  assert.equal(text, 'click 10 10\n')
  assert.equal(captured.url, 'http://x.local/v1/chat/completions')
  assert.equal(captured.body.model, 'vision-1')
  const last = captured.body.messages.at(-1)
  assert.ok(Array.isArray(last.content))
  assert.equal(last.content[0].type, 'text')
  assert.equal(last.content[1].type, 'image_url')
  assert.match(last.content[1].image_url.url, /^data:image\/jpeg;base64,/)
  assert.match(last.content[0].text, /#1 AXButton/)
  assert.match(last.content[0].text, /Task: click the button/)
  assert.match(captured.body.messages[0].content, /done/)
})

test('the planner without a frame (or with useImages false) sends text only', async () => {
  let captured = null
  const fakeFetch = async (url, init) => {
    captured = JSON.parse(init.body)
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }), releaseLock() {} }) } }
  }
  const plan = createOpenAiPlanner({ baseUrl: 'http://x.local/v1', model: 'm', fetchImpl: fakeFetch, useImages: false })
  for await (const _ of plan({ task: 'x', frame: { width: 100, height: 100 }, history: [] })) {}
  assert.equal(typeof captured.messages.at(-1).content, 'string')
})

test('host planner maps ctx.llm.stream text-delta chunks and raises on error finish', async () => {
  const llm = {
    stream({ provider, model, messages }) {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'move 1 ' }
        yield { type: 'text-delta', index: 0, text: '2\n' }
        yield { type: 'text-delta', index: 0, text: 'done "ok"\n' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  let out = ''
  for await (const c of createHostPlanner({ llm, provider: 'p', model: 'm' })({ task: 't', frame: { width: 10, height: 10 }, history: [] })) out += c
  assert.equal(out, 'move 1 2\ndone "ok"\n')

  const failing = { stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } } })() }
  await assert.rejects(async () => { for await (const _ of createHostPlanner({ llm: failing, provider: 'p', model: 'm' })({ task: 't', history: [] })) {} }, /boom/)
})

test('createPlannerForRoute returns null without a model and never throws', () => {
  assert.equal(createPlannerForRoute({ route: { provider: 'p', model: '' }, llm: null }), null)
  const planner = createPlannerForRoute({ route: { provider: 'no-such-provider-xyz', model: 'm' }, llm: { stream() {} } })
  assert.equal(typeof planner, 'function')
})

test('explicit live route wins over a stale ~/.dsh/nico/settings.json (host-selected model is used)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-model-route-'))
  const staleHome = join(dir, 'stale-home')
  mkdirSync(join(staleHome, '.dsh', 'nico'), { recursive: true })
  writeFileSync(join(staleHome, '.dsh', 'nico', 'settings.json'), JSON.stringify({ reasoning: { provider: 'nothing-llm', model: 'qwen3.8-27b' } }))
  mkdirSync(join(staleHome, '.dsh', 'profiles', 'desktop'), { recursive: true })
  writeFileSync(join(staleHome, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), ['- id: llm-pi-ai', '  config:', '    providers:', '      nothing-llm:', '        baseURL: http://127.0.0.1:9/v1', '        apiKeyEnv: NICO_TEST_NO_SUCH_KEY'].join('\n'))
  const oldHome = process.env.HOME
  const oldNico = process.env.NICO_HOME
  process.env.HOME = staleHome
  process.env.NICO_HOME = staleHome
  try {
    let seenModel = null
    const fakeFetch = async (url, init) => {
      seenModel = JSON.parse(init.body).model
      return { ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }), releaseLock() {} }) } }
    }
    const plan = createPlannerForRoute({
      route: { provider: 'nothing-llm', model: 'deepseek-v4.1-flash-fireworks' },
      useImages: false, fetchImpl: fakeFetch,
    })
    for await (const _ of plan({ task: 't', frame: { width: 10, height: 10 }, history: [] })) {}
    assert.equal(seenModel, 'deepseek-v4.1-flash-fireworks', 'the explicitly passed live route is used')
    let defaultSeen = null
    const planDefault = createPlannerForRoute({ useImages: false, fetchImpl: async (url, init) => { defaultSeen = JSON.parse(init.body).model; return { ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }), releaseLock() {} }) } } } })
    for await (const _ of planDefault({ task: 't', history: [] })) {}
    assert.equal(defaultSeen, 'qwen3.8-27b', 'without a live route the legacy file is the fallback (daemon)')
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome
    if (oldNico === undefined) delete process.env.NICO_HOME; else process.env.NICO_HOME = oldNico
  }
})