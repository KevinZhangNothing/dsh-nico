import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNativeExecutor } from '../lib/brain/executor.mjs'
import { runTask } from '../lib/brain/loop.mjs'

const fake = fileURLToPath(new URL('../scripts/fake-executor.mjs', import.meta.url))

function makeHelper() {
  const dir = mkdtempSync(join(tmpdir(), 'nico-exec-int-'))
  const helper = join(dir, 'fake-exec')
  writeFileSync(helper, '#!' + process.execPath + '\nimport ' + JSON.stringify('file://' + fake) + '\n')
  chmodSync(helper, 0o755)
  return { dir, helper }
}

test('runTask drives the native executor bridge end to end (fake helper)', { timeout: 10000 }, async () => {
  const { dir, helper } = makeHelper()
  const exec = createNativeExecutor({ helperPath: helper, captureDir: join(dir, 'frames'), mode: 'background', settleMs: 10 })
  const seen = []
  try {
    const title = 'Fixture task'
    const plan = async function* ({ task, frame, elements, history, turn }) {
      seen.push({ turn, frame: frame?.width, els: elements?.size, historyLen: history.length })
      if (turn === 1) {
        const el = [...elements.values()].find((e) => e.title === 'Search')
        yield 'click #' + el.id + '\n'
        yield 'type "hello world"\n'
        yield 'press Return\n'
      } else {
        yield 'done "typed and submitted"\n'
      }
    }
    const startFrame = await exec.capture()
    const startEls = await exec.elements()
    assert.equal(exec.child === null, false)
    const gateCalls = []
    const result = await runTask({
      task: 'search hello world', frame: startFrame, elements: startEls.elements,
      plan,
      gate: async (cmd) => { gateCalls.push(cmd.verb); return { verdict: 'allow' } },
      maxTurns: 4, onEvent: () => {},
      execute: (cmd, ctx) => exec.execute(cmd, ctx),
    })
    assert.equal(result.ok, true, JSON.stringify(result.error || result.reason))
    assert.equal(result.reason, 'done')
    assert.equal(result.summary, 'typed and submitted')
    // turn 1 has frame + element table and ran all three commands; turn 2 sees new history
    assert.equal(seen[0].els, 2)
    assert.equal(seen[0].frame, 1000)
    assert.equal(seen[1].turn, 2)
    assert.ok(seen[1].historyLen >= 4, 'history contains the three actions + results')
    assert.deepEqual(gateCalls, ['click', 'type', 'press'])
    const statuses = result.commands.map((c) => c.verb + ':' + c.status)
    assert.deepEqual(statuses, ['click:ok', 'type:ok', 'press:ok', 'done:done'])
    // six clocks present for physical commands, results carried fresh frames
    for (const c of result.commands.slice(0, 3)) {
      for (const k of ['observed', 'lineDone', 'gateStart', 'gateDone', 'dispatch', 'settled']) {
        assert.equal(typeof c[k], 'number', c.verb + '.' + k)
      }
    }
  } finally {
    await exec.close()
    assert.equal(exec.child, null)
  }
})