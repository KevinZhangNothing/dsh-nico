import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addressedHeuristic, completeHeuristic, createDecider } from '../lib/brain/decider.mjs'
import { readLogs, replayEntries, formatReplay, summarizeBench, benchReport } from '../lib/brain/replay.mjs'
import { createBrainRunner, isLongTailRequest } from '../lib/brain/runner.mjs'

test('decider heuristics and injected decisions', async () => {
  assert.equal(addressedHeuristic('按回车').addressed, true)
  assert.equal(addressedHeuristic('今天天气不错').addressed, true, 'push-to-talk release is direct')
  assert.equal(addressedHeuristic('你吃饭了吗？').addressed, false)
  assert.equal(addressedHeuristic('hi', { hasHotkey: false }).addressed, false)
  assert.equal(completeHeuristic({ reason: 'done' }).done, true)
  assert.equal(completeHeuristic({ reason: 'max-turns' }).done, false)
  const d = createDecider({ addressed: () => ({ addressed: true, confidence: 'high', reason: 'model' }), complete: async () => { throw new Error('boom') } })
  assert.equal((await d.isAddressed('x')).reason, 'model')
  assert.equal((await d.isComplete({ reason: 'done' })).done, true)
})

test('replay formats the six clocks and bench aggregates per verb', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-replay-test-'))
  const file = join(dir, 'tasks.jsonl')
  const e1 = { task: 'click it', ok: true, reason: 'done', turns: 1, elapsedMs: 1234, commands: [
    { index: 1, verb: 'click', status: 'ok', observed: 10, lineStart: 20, lineDone: 30, queued: 30, gateStart: 30, gateDone: 35, dispatch: 36, settled: 80, summary: 'clicked' },
    { index: 2, verb: 'press', status: 'denied', observed: 10, lineDone: 50, queued: 50, gateStart: 50, gateDone: 55 },
    { index: 3, verb: 'done', status: 'done', observed: 10, lineDone: 70 },
  ], spoken: ['done'], notes: [] }
  const e2 = { task: 'scroll', ok: false, reason: 'max-turns', turns: 2, elapsedMs: 500, commands: [
    { index: 1, verb: 'click', status: 'ok', lineDone: 10, dispatch: 20, settled: 60 },
  ] }
  writeFileSync(file, [JSON.stringify(e1), 'not json', '', JSON.stringify(e2)].join('\n'))
  const logs = readLogs(file)
  assert.equal(logs.length, 2)
  assert.equal(replayEntries(logs).length, 2)
  assert.equal(replayEntries(logs, '2')[0].task, 'scroll')
  assert.equal(replayEntries(logs, 'click it')[0].task, 'click it')
  const text = formatReplay(e1)
  assert.match(text, /task: click it/)
  assert.match(text, /click\tok\t10\t20\t30\t30\t30\t35\t36\t80/)
  assert.match(text, /press\tdenied/)
  const s = summarizeBench(logs)
  assert.equal(s.runs, 2)
  assert.equal(s.ok, 1)
  assert.equal(s.perVerb.click.n, 2)
  assert.equal(s.perVerb.click.ok, 2)
  assert.equal(s.perVerb.press.denied, 1)
  assert.match(benchReport(logs), /verb\tn\tok\tdenied/)
})

test('long-tail requests return handled:false for the DSH session; normal ones stay in the brain', async () => {
  for (const t of ['运行一下这个脚本', '用终端查看日志', 'git 提交一下']) assert.equal(isLongTailRequest(t), true, t)
  for (const t of ['按回车', '在文档里输入 hello', '打开 Safari']) assert.equal(isLongTailRequest(t), false, t)
  const ex = { async capture() { throw new Error('must not touch screen') }, async close() {} }
  let plannerCalls = 0
  const runner = createBrainRunner({ planner: async function* () { plannerCalls++ }, executorInstance: ex, logPath: null })
  const r = await runner.run('用终端查看日志')
  assert.equal(r.handled, false)
  assert.equal(r.reason, 'long-tail')
  assert.equal(plannerCalls, 0)
})

test('runner accepts a live config reference ({get}) as mode and unwraps it', () => {
  const ex = { async capture() { throw new Error('not called') }, async close() {} }
  const runner = createBrainRunner({ mode: { get: () => 'background' }, executorInstance: ex, logPath: null })
  assert.equal(typeof runner.run, 'function')
  assert.throws(() => createBrainRunner({ mode: 'bogus-mode', executorInstance: ex, logPath: null }), /unknown brain mode/)
})

test('summarizeBench survives a malformed commands field', () => {
  const logs = [{ task: 'bad', ok: false, commands: 5 }, { task: 'ok', ok: true, commands: [{ verb: 'click', status: 'ok' }] }]
  const s = summarizeBench(logs)
  assert.equal(s.runs, 2)
  assert.equal(s.perVerb.click.n, 1)
})

test('index.js declares brainRunner in the apply scope and closes it in the returned cleanup', () => {
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  const applyIdx = src.indexOf('export function apply(')
  const startIdx = src.indexOf('const start = async () =>', applyIdx)
  const declIdx = src.indexOf('let brainRunner = null', applyIdx)
  assert.ok(declIdx > applyIdx && declIdx < startIdx, 'brainRunner declared before start() in apply scope')
  assert.equal(src.split('let brainRunner = null').length, 2, 'only one declaration of brainRunner')
  const cleanupIdx = src.lastIndexOf('return () => {', src.length)
  const cleanup = src.slice(cleanupIdx)
  assert.match(cleanup, /Promise\.resolve\(brainRunner\?\.close\?\.\(\)\)/)
  const brainStart = src.indexOf('const brainMode = String(unwrap(config?.brain?.mode)')
  assert.ok(brainStart > 0, 'brain mode is unwrapped from a volatile config leaf')
})

test('index.js wires the live selected reasoning route into planner and risk-model completer, not settings.json', () => {
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.match(src, /settings\?\.reasoningRoute\?\.\(\)/)
  assert.match(src, /createPlannerForRoute\(\{ llm: ctx\.get\?\.\('llm'\) \|\| null, reasoningEffort: brainEffort, \.\.\.routeOption \}\)/)
  assert.match(src, /createCompleterForRoute\(\{ llm: ctx\.get\?\.\('llm'\) \|\| null, \.\.\.routeOption \}\)/)
})
