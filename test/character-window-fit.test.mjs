import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

function loadModel() {
  const messages = []
  const canvas = { getContext: () => ({}) }
  const model = {
    width: 200,
    height: 400,
    anchor: { set() {} },
    scale: { set() {} },
    position: { set() {} },
    internalModel: { on() {}, coreModel: {} },
    getBounds: () => ({ x: 93, y: 5, width: 120, height: 180 }),
  }
  const app = {
    renderer: { width: 0, height: 0, resize(w, h) { this.width = w; this.height = h } },
    stage: { addChild() {} },
  }
  class XMLHttpRequest { open() {} }
  const ctx = {
    console: { log() {} },
    document: { getElementById: () => canvas },
    XMLHttpRequest,
    window: { webkit: { messageHandlers: { nicoHead: { postMessage: (m) => messages.push(m) } } } },
    PIXI: {
      Application: function () { return app },
      live2d: { Live2DModel: { from: async () => model }, MotionPriority: { FORCE: 2 } },
    },
    addEventListener() {},
    requestAnimationFrame() {},
    innerWidth: 306,
    innerHeight: 200,
    setInterval,
    clearInterval,
  }
  vm.createContext(ctx)
  vm.runInContext(read('native/overlay/model.js'), ctx)
  return new Promise((resolve) => setImmediate(() => resolve(messages)))
}

test('model fit reports the horizontal content bounds with the head position', async () => {
  const messages = await loadModel()
  assert.equal(messages.length, 1)
  assert.equal(messages[0].x, 153)
  assert.equal(messages[0].y, 5)
  assert.equal(messages[0].contentX, 93)
  assert.equal(messages[0].contentWidth, 120)
})

test('swift consumes content bounds and stops using fixed width for companion geometry', () => {
  const swift = read('native/bubble.swift')
  assert.match(swift, /contentX/)
  assert.match(swift, /contentWidth/)
  assert.doesNotMatch(swift, /charOrigin\.x \+ CHAR_W/)
  assert.doesNotMatch(swift, /o\.x \+ CHAR_W/)
  assert.doesNotMatch(swift, /f\.midX - CHAR_W/)
})
