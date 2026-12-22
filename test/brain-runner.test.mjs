import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrainRunner } from '../lib/brain/runner.mjs'

function fakeExecutor(opts = {}) {
  const calls = { capture: 0, elements: 0, execute: [] }
  const frame = { width: 1000, height: 800, app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' }, t: 1, path: '/tmp/none.jpg' }
  const els = new Map([[1, { id: 1, role: 'AXButton', title: 'Search', enabled: true }]])
  const ex = {
    calls,
    async capture() { calls.capture++; return { ...frame } },
    async elements() { calls.elements++; return { elements: els, app: frame.app } },
    async execute(cmd, ctx) {
      calls.execute.push(cmd)
      if (opts.fail?.(cmd)) return { ok: false, summary: 'element missing' }
      return { ok: true, summary: 'did ' + cmd.verb, ...(opts.noRefresh ? {} : { frame: { ...frame, t: 2 }, elements: els }) }
    },
    async close() {},
  }
  return ex
}

test('an instant command runs with zero planner calls and zero screen capture for keys', async () => {
  let plannerCalls = 0
  const planner = async function* () { plannerCalls++ ; yield 'done "never"\n' }
  const ex = fakeExecutor()
  const runner = createBrainRunner({ planner, executorInstance: ex, logPath: null })
  const r = await runner.run('按回车')
  assert.equal(r.handled, true)
  assert.equal(r.ok, true)
  assert.equal(r.via, 'instant')
  assert.equal(plannerCalls, 0)
  assert.equal(ex.calls.capture, 0, 'key presses need no screenshot')
  assert.deepEqual(ex.calls.execute.map((c) => c.verb), ['press'])
  assert.equal(ex.calls.execute[0].key, 'Return')
})

test('instant scroll captures once and scrolls down at the frame centre', async () => {
  const ex = fakeExecutor()
  const runner = createBrainRunner({ planner: null, executorInstance: ex, logPath: null })
  const r = await runner.run('往下滚')
  assert.equal(r.handled, true)
  assert.equal(ex.calls.capture, 1)
  const cmd = ex.calls.execute[0]
  assert.equal(cmd.verb, 'scroll')
  assert.equal(cmd.x, 500)
  assert.equal(cmd.y, 400)
  assert.equal(cmd.dx, 0)
  assert.ok(cmd.dy < 0, 'negative dy scrolls down')
  // repeat reuses the last scroll direction without the planner
  const r2 = await runner.run('再滚一点')
  assert.equal(r2.via, 'instant')
  assert.equal(ex.calls.execute[1].verb, 'scroll')
  assert.ok(Math.abs(ex.calls.execute[1].dy) < Math.abs(cmd.dy), 'little amount is smaller than a page')
})

test('a gated instant command is not executed and reports the reason', async () => {
  const ex = fakeExecutor()
  const runner = createBrainRunner({ executorInstance: ex, logPath: null, gate: { assess: async () => ({ verdict: 'confirm', reason: '需要确认' }) } })
  const r = await runner.run('输入我的密码')
  assert.equal(r.handled, true)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'gated')
  assert.equal(r.reply, '需要确认')
  assert.equal(ex.calls.execute.length, 0)
})

test('a non-instant task streams the planner over a fresh frame and element table', async () => {
  const ex = fakeExecutor()
  const seen = []
  async function* planner(ctx) {
    seen.push(ctx)
    if (ctx.turn === 1) {
      yield 'press #1\n'
      yield 'type "hello"\n'
    } else yield 'done "searched"\n'
  }
  const runner = createBrainRunner({ planner, executorInstance: ex, logPath: null })
  const progress = []
  const r = await runner.run('搜索 hello', { onProgress: (ev) => progress.push(ev) })
  assert.equal(r.handled, true)
  assert.equal(r.ok, true)
  assert.equal(r.via, 'planner')
  assert.equal(r.reply, 'searched')
  assert.equal(ex.calls.capture, 1, 'one frame for the first plan turn')
  assert.equal(ex.calls.elements >= 1, true)
  assert.equal(seen[0].frame.width, 1000)
  assert.equal(seen[0].elements.size, 1)
  assert.ok(progress.some((p) => p.kind === 'tool' && p.tool === 'press'))
  assert.ok(progress.some((p) => p.kind === 'tool-result' && p.status === 'ok'))
  assert.deepEqual(ex.calls.execute.map((c) => c.verb), ['press', 'type'])
})

test('without a planner a non-instant utterance is handed back to the caller (DSH fallback)', async () => {
  const ex = fakeExecutor()
  const runner = createBrainRunner({ planner: null, executorInstance: ex, logPath: null })
  const r = await runner.run('帮我整理一下这个文件夹')
  assert.equal(r.handled, false)
  assert.equal(ex.calls.capture, 0, 'no screen access when the request goes to DSH')
  assert.equal(ex.calls.execute.length, 0)
})

test('planner/model failure hands back to the DSH fallback, and abort says stopped', async () => {
  const ex = fakeExecutor()
  const broken = () => { throw new Error('model route broken') }
  const runner = createBrainRunner({ planner: broken, executorInstance: ex, logPath: null })
  const r = await runner.run('打开并搜索')
  assert.equal(r.handled, false)
  assert.match(r.error, /model route broken/)

  const ac = new AbortController()
  async function* plan({ signal }) {
    yield 'press Return\n'
    ac.abort()
    await new Promise(() => {})
  }
  const runner2 = createBrainRunner({ planner: plan, executorInstance: ex, logPath: null })
  const r2 = await runner2.run('回车然后等待', { signal: ac.signal })
  assert.equal(r2.handled, true)
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'aborted')
})

test('an executor failure produces a failed reply rather than throwing', async () => {
  const ex = fakeExecutor({ fail: (cmd) => cmd.verb === 'press' })
  const runner = createBrainRunner({ planner: async function* ({ turn }) { if (turn === 1) yield 'press #1\n'; else yield 'done "ok"\n' }, executorInstance: ex, logPath: null })
  const r = await runner.run('点击搜索')
  assert.equal(r.handled, true)
  assert.equal(r.ok, true, 'planner recovered after the failed action')
  assert.equal(ex.calls.execute.filter((c) => c.verb === 'press').length, 1)
})

function watchableExecutor() {
  const listeners = new Set()
  const ex = {
    async capture() { return { width: 1000, height: 800, app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' }, path: '/tmp/none.jpg' } },
    async elements() { return { elements: new Map(), app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' } } },
    async execute() { return { ok: true } },
    async watch() { return { watching: true } },
    async unwatch() { return { watching: false } },
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    emit(ev) { for (const fn of [...listeners]) fn(ev) },
    listeners,
    async close() {},
  }
  return ex
}

test('the input watch stops a running task on Esc twice and pauses on human input', async () => {
  for (const [event, expected] of [['stop', '已停止。'], ['input', '检测到你在操作，已暂停。']]) {
    const ex = watchableExecutor()
    async function* plan() { yield 'wait 10\n'; await new Promise(() => {}) }
    const runner = createBrainRunner({ planner: plan, executorInstance: ex, logPath: null })
    const p = runner.run('做一个长任务')
    // wait until the plan is streaming (watch is active)
    for (let i = 0; i < 100; i++) { if (ex.listeners.size > 0) break; await new Promise((r) => setTimeout(r, 5)) }
    assert.equal(ex.listeners.size, 1, 'watch listener attached during the task')
    ex.emit({ event })
    const r = await p
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'aborted')
    assert.equal(r.reply, expected)
    assert.equal(r.stopReason, event === 'stop' ? 'stop' : 'input')
    assert.equal(ex.listeners.size, 0, 'watch listener removed after the task ends')
  }
})

test('the caller signal still aborts by default and helper events after a task are ignored', async () => {
  const ex = watchableExecutor()
  let release
  const gate = new Promise((r) => { release = r })
  async function* plan() { yield 'wait 10\n'; await gate; yield 'done "late"\n' }
  const runner = createBrainRunner({ planner: plan, executorInstance: ex, logPath: null })
  const ac = new AbortController()
  const p = runner.run('任务', { signal: ac.signal })
  await new Promise((r) => setTimeout(r, 30))
  ac.abort()
  const r = await p
  assert.equal(r.reason, 'aborted')
  assert.equal(r.reply, '已停止。')
  release()
  ex.emit({ event: 'stop' })
  assert.equal(ex.listeners.size, 0)
  assert.equal(runner.lastExecutorEventHook ?? null, null)
})

test('missing permissions block inchstram instant commands before any screen access or execute', async () => {
  const calls = { status: 0, capture: 0, elements: 0, execute: 0 }
  const ex = {
    async status() { calls.status++; return { accessibility: false, screenRecording: true, listenEvents: true, postEvents: true } },
    async capture() { calls.capture++; return { width: 1000, height: 800 } },
    async elements() { calls.elements++; return { elements: new Map(), app: {} } },
    async execute() { calls.execute++; return { ok: true } },
    async close() {},
  }
  let plannerCalls = 0
  const planner = async function* () { plannerCalls++ }
  const runner = createBrainRunner({ planner, executorInstance: ex, logPath: null })
  for (const text of ['按回车', '往下滚', '在文档里输入 hello']) {
    const r = await runner.run(text)
    assert.equal(r.handled, true)
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'permission')
    assert.match(r.reply, /需要授权：辅助功能/)
    assert.ok(Array.isArray(r.missing) && r.missing.includes('accessibility'))
  }
  assert.equal(calls.execute, 0, 'no input actions without permission')
  assert.equal(calls.capture, 0, 'no screen capture without permission')
  assert.equal(calls.elements, 0)
  assert.equal(plannerCalls, 0, 'no planner call when permission is missing')
  assert.equal(calls.status, 3, 'status checked for each attempt')
})

test('ready permissions allow instant commands as before', async () => {
  const calls = { status: 0, execute: 0 }
  const ex = {
    async status() { calls.status++; return { accessibility: true, screenRecording: true, listenEvents: true, postEvents: true } },
    async capture() { return { width: 1000, height: 800 } },
    async elements() { return { elements: new Map(), app: {} } },
    async execute() { calls.execute++; return { ok: true } },
    async close() {},
  }
  const runner = createBrainRunner({ planner: null, executorInstance: ex, logPath: null })
  const r = await runner.run('按回车')
  assert.equal(r.via, 'instant')
  assert.equal(r.ok, true)
  assert.equal(calls.execute, 1)
})

test('completeModel wired through runner is called with {system,user} when the planner ends without done', { timeout: 5000 }, async () => {
  const ex = fakeExecutor()
  let prompt = null
  async function* plan({ turn }) { if (turn === 1) yield 'press Return\n'; else yield 'say "done-ish"\n' }
  const runner = createBrainRunner({ planner: plan, executorInstance: ex, logPath: null, maxTurns: 2, completeModel: async (p) => { prompt = p; return '{"done":true,"reason":"model says done"}' } })
  const r = await runner.run('按回车并结束')
  assert.equal(r.handled, true)
  assert.ok(prompt, 'completeModel was called')
  assert.match(prompt.system, /JSON/)
  assert.match(prompt.user, /按回车并结束/)
  assert.equal(r.done, true)
})

test('English send-type tasks are covered by the local safety floor too', async () => {
  const { createGate } = await import('../lib/brain/gate.mjs')
  const gate = createGate({ decide: async () => ({ verdict: 'allow', reason: 'model' }) })
  const r = await gate.assess({ verb: 'click', element: { title: 'Send' }, raw: 'click #4' }, { task: 'send the email now' })
  assert.equal(r.verdict, 'confirm')
  const r2 = await gate.assess({ verb: 'press', key: 'Return' }, { task: 'please send it' })
  assert.equal(r2.verdict, 'confirm')
})

test('an instant open of an unknown app name falls through to the planner with the installed-apps list', async () => {
  const executed = []
  let seenCtx = null
  async function* planner(ctx) {
    seenCtx = ctx
    if (ctx.turn === 1) yield 'open "Lark"\n'
    else yield 'done "opened Lark"\n'
  }
  const ex = {
    async status() { return { accessibility: true, screenRecording: true, listenEvents: true, postEvents: true } },
    async resolveApp(name) { return name === 'Lark' ? { found: true, name: 'Lark', path: '/Applications/LarkSuite.app', bundleId: 'com.larksuite.larkApp' } : { found: false } },
    async listApps() { return [{ name: 'Lark', displayName: 'Lark', aliases: ['Lark', 'LarkSuite'], file: 'LarkSuite.app', bundleId: 'com.larksuite.larkApp' }] },
    async capture() { return { width: 1000, height: 800, app: { name: 'Finder', bundleId: 'com.apple.finder' }, path: '/tmp/none.jpg' } },
    async elements() { return { elements: new Map(), app: { name: 'Finder' } } },
    async execute(cmd) { executed.push(cmd.verb + ':' + (cmd.text ?? '')); return { ok: true, summary: 'did ' + cmd.verb } },
    async watch() { return { watching: true } }, async unwatch() { return { watching: false } },
    async close() {},
  }
  const runner = createBrainRunner({ planner, executorInstance: ex, logPath: null })
  const r = await runner.run('打开Luck')
  assert.equal(r.handled, true)
  assert.equal(r.via, 'planner')
  assert.deepEqual(executed, ['open:Lark'], 'planner opens the resolved installed app, not the misheard name')
  assert.ok(seenCtx.installedApps && seenCtx.installedApps[0].name === 'Lark')
})

test('an unknown app with no planner gets a clarifying reply and executes nothing', async () => {
  const executed = []
  const ex = {
    async status() { return { accessibility: true, screenRecording: true, listenEvents: true, postEvents: true } },
    async resolveApp() { return { found: false } },
    async listApps() { return [] },
    async execute(cmd) { executed.push(cmd.verb); return { ok: true } },
    async close() {},
  }
  const runner = createBrainRunner({ planner: null, executorInstance: ex, logPath: null })
  const r = await runner.run('打开Luck')
  assert.equal(r.handled, true)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'app-not-found')
  assert.match(r.reply, /没有找到叫“Luck”的应用/)
  assert.equal(executed.length, 0)
})

test('a real installed app still takes the zero-model instant path with its canonical name', async () => {
  const executed = []
  const ex = {
    async status() { return { accessibility: true, screenRecording: true, listenEvents: true, postEvents: true } },
    async resolveApp(name) { return { found: true, name: 'Safari', original: name } },
    async execute(cmd) { executed.push(cmd.text); return { ok: true } },
    async close() {},
  }
  let plannerCalls = 0
  const runner = createBrainRunner({ planner: async function* () { plannerCalls++ }, executorInstance: ex, logPath: null })
  const r = await runner.run('打开Safari')
  assert.equal(r.via, 'instant')
  assert.equal(plannerCalls, 0)
  assert.deepEqual(executed, ['Safari'])
})
