import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const src = (p) => readFileSync(fileURLToPath(new URL('../' + p, import.meta.url)), 'utf8')

test('bubble.swift has a left-hand refresh button symmetric with the new-session button', () => {
  const s = src('native/bubble.swift')
  assert.match(s, /let refreshSessionsButton: NSButton/)
  assert.match(s, /string: "刷新会话"/)
  assert.match(s, /refreshSessionsButton\.action = #selector\(refreshSessionsClicked\)/)
  assert.match(s, /charBox\.addSubview\(refreshSessionsButton\)/)
  assert.match(s, /@objc func refreshSessionsClicked\(\)\s*\{[\s\S]{0,400}refresh-sessions/)
  assert.match(s, /Data\("\{\\"event\\":\\"refresh-sessions\\"\}\S*"/)
  // symmetric around the reported head centre via one shared gap (see nicoButtonLayout)
  assert.match(s, /let gap = max\(minGap, min\(cx - margin - refreshW, \(width - margin - newW\) - cx\)\)/)
  assert.match(s, /let minGap: CGFloat = 0/)
  assert.match(s, /rx = cx - gap - refreshW/)
  assert.match(s, /nx = cx \+ gap/)
  // the existing new-session behaviour and button stay intact
  assert.match(s, /newSessionButton\.action = #selector\(newSessionClicked\)/)
  assert.match(s, /\{"event":"new-session"\}/)
})

test('host index.js handles refresh-sessions by bumping the hub and registers the exact web route', () => {
  const s = src('lib/index.js')
  assert.match(s, /import \{ createSessionRefreshHub \} from '\.\/session-refresh\.mjs'/)
  assert.match(s, /const refreshHub = createSessionRefreshHub\(\)/)
  const handler = s.indexOf("event === 'refresh-sessions'")
  const bump = s.indexOf('refreshHub.bump()', handler)
  assert.ok(handler > 0 && bump > handler, 'refresh-sessions event bumps the sequence')
  assert.ok(s.indexOf("event !== 'new-session'", handler) > bump, 'old new-session handler still exists after')
  assert.match(s, /ctx\.inject\(\['webServer'\]/)
  assert.match(s, /webServer\.register\(refreshHub\.route\(\)\)/)
})

test('web client polls the sequence and refreshes the sessions service on change', () => {
  const s = src('lib/client.js')
  assert.match(s, /fetch\('\/dsh-nico\/session-refresh\/seq'/)
  assert.match(s, /ctx\.get\('sessions'\)/)
  assert.match(s, /typeof sessions\.refresh === 'function'/)
  assert.match(s, /await sessions\.refresh\(\)/)
  assert.match(s, /setInterval\(tick, 1000\)/)
  // the polling must not create a new session or send a model prompt
  const i = s.indexOf('session-refresh-poll')
  const block = s.slice(s.lastIndexOf('// 「刷新会话」', i), i + 120)
  assert.doesNotMatch(block, /createSession|resetSession|remote\.session\.prompt|runCommand/)
})