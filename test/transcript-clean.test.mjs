import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanTranscript } from '../lib/stt.mjs'

test('cleanTranscript drops noise annotations and keeps speech', () => {
  assert.equal(cleanTranscript('[BLANK_AUDIO]'), '')
  assert.equal(cleanTranscript('(coughing)'), '')
  assert.equal(cleanTranscript('♪'), '')
  assert.equal(cleanTranscript('  [BLANK_AUDIO]  '), '')
  assert.equal(cleanTranscript('(coughing) 打开设置'), '打开设置')
  assert.equal(cleanTranscript('好的♪'), '好的')
  assert.equal(cleanTranscript('你好，世界'), '你好，世界')
  assert.equal(cleanTranscript(''), '')
  assert.equal(cleanTranscript(null), '')
})