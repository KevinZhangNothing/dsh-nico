import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionRefreshHub, SESSION_REFRESH_PATH } from '../lib/session-refresh.mjs'

function fakeRes() {
  const r = { status: 0, headers: null, body: '' }
  r.writeHead = (s, h) => { r.status = s; r.headers = h || {} }
  r.end = (b) => { r.body = b || '' }
  return r
}

test('hub sequence is monotonic and never resets', () => {
  const hub = createSessionRefreshHub()
  assert.equal(hub.seq, 0)
  assert.equal(hub.bump(), 1)
  assert.equal(hub.bump(), 2)
  assert.equal(hub.seq, 2)
})

test('GET returns {"seq":n} as JSON with no-store (so the poller never sees a cached value)', () => {
  const hub = createSessionRefreshHub()
  hub.bump(); hub.bump(); hub.bump()
  const res = fakeRes()
  hub.handler({ method: 'GET' }, res)
  assert.equal(res.status, 200)
  assert.match(res.headers['Content-Type'], /application\/json/)
  assert.equal(res.headers['Cache-Control'], 'no-store')
  assert.deepEqual(JSON.parse(res.body), { seq: 3 })
})

test('non-GET methods are refused with 405 and HEAD is allowed', () => {
  const hub = createSessionRefreshHub()
  const post = fakeRes()
  hub.handler({ method: 'POST' }, post)
  assert.equal(post.status, 405)
  assert.equal(post.headers.Allow, 'GET, HEAD')
  const head = fakeRes()
  hub.handler({ method: 'HEAD' }, head)
  assert.equal(head.status, 200)
})

test('route is an exact, authenticated webServer route on a Nico-owned path', () => {
  const hub = createSessionRefreshHub()
  const route = hub.route()
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, '/dsh-nico/session-refresh/seq')
  assert.equal(route.path, SESSION_REFRESH_PATH)
  assert.equal(route.auth, 'required')
  assert.equal(route.handler, hub.handler)
})

test('hub handler serves a live JSON sequence over real HTTP', async () => {
  const http = await import('node:http')
  const hub = createSessionRefreshHub()
  const server = http.createServer((req, res) => hub.handler(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const base = 'http://127.0.0.1:' + server.address().port
    const r1 = await fetch(base + hub.path)
    assert.equal(r1.status, 200)
    assert.equal(r1.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await r1.json(), { seq: 0 })
    hub.bump()
    const r2 = await fetch(base + hub.path)
    assert.deepEqual(await r2.json(), { seq: 1 })
  } finally { await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.() }) }
})
