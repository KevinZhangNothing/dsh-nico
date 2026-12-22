// Host-side signal for the bubble's "刷新会话" button.
//
// Flow: native bubble button writes {'event':'refresh-sessions'} on stdout →
// lib/index.js bumps this hub's sequence → lib/client.js (DSH web client
// plugin) polls the exact web route below once a second while the page is
// visible and, when the sequence moves, calls ctx.sessions.refresh()
// (remote.session.list({})), so the sidebar re-pulls every workspace's
// session list from the Host instead of staying on its cached baseline.
//
// The route is an exact web route on a Nico-owned path (same pattern as
// dsh-context-saver's config route): auth "required" = the same admitted
// Peer/cookie the web client already uses for its gateway calls.

export const SESSION_REFRESH_PATH = '/dsh-nico/session-refresh/seq'

export function createSessionRefreshHub({ path = SESSION_REFRESH_PATH } = {}) {
  let seq = 0
  const handler = (req, res) => {
    try {
      if (req && req.method && req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' })
        res.end()
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify({ seq }))
    } catch {}
  }
  return {
    path,
    get seq() { return seq },
    // Called when the native bubble button emits its event. Monotonic; never
    // resets so a polling client can tell "changed" from its last seen value.
    bump() { seq += 1; return seq },
    handler,
    route() { return { kind: 'exact', path, auth: 'required', handler } },
  }
}