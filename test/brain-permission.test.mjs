import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { missingPermissions, permissionMessage, openPermissionSettings, PERMISSION_GUIDE } from '../lib/brain/permission.mjs'
import { brainModeOptions, BRAIN_MODE_OPTIONS } from '../lib/brain/settings-fields.mjs'

test('missingPermissions reports missing grants and tolerates old helpers without listenEvents', () => {
  assert.deepEqual(missingPermissions({ accessibility: true, screenRecording: true, listenEvents: true, postEvents: true }), [])
  assert.deepEqual(missingPermissions({ accessibility: false, screenRecording: false, listenEvents: false }), ['accessibility', 'screenRecording', 'listenEvents'])
  assert.deepEqual(missingPermissions({ accessibility: true, screenRecording: true }), [], 'old helper: absent fields are unknown, not missing')
  assert.match(permissionMessage(['accessibility', 'screenRecording']), /需要授权：辅助功能、屏幕录制/)
  assert.equal(permissionMessage([]), '')
})

test('openPermissionSettings opens the right pane and never throws', () => {
  let opened = null
  const ok = openPermissionSettings('accessibility', { spawnImpl: (cmd, args) => { opened = [cmd, ...args]; return { on() {}, unref() {} } } })
  assert.equal(ok, true)
  assert.equal(opened[0], 'open')
  assert.match(opened[1], /Privacy_Accessibility/)
  assert.equal(openPermissionSettings('nonsense'), false)
  assert.ok(PERMISSION_GUIDE.screenRecording.hint.includes('屏幕录制'))
})

test('the settings tab renders the brain mode and effort fields bound to brain.* config', () => {
  const c = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(c, /id: 'nico-brain-mode'/)
  assert.match(c, /path: \['brain', 'mode'\]/)
  assert.match(c, /id: 'nico-brain-effort'/)
  assert.match(c, /path: \['brain', 'reasoningEffort'\]/)
  assert.deepEqual(BRAIN_MODE_OPTIONS.map((o) => o.value), ['', 'drive', 'background', 'dry-run', 'guide'])
  assert.equal(brainModeOptions('background').filter((o) => o.value === 'background').length, 1)
  assert.equal(brainModeOptions('weird').at(-1).value, 'weird')
})
