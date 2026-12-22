// Change-gated frame sampling that runs ONLY while a brain task is active.
// Between actions the screen may change on its own (loads, notifications); a
// periodic capture compares a cheap digest of the screenshot and keeps the
// newest changed frame, timestamped, for the next planning turn. Sampling
// stops when the task ends. Idle time: no timer, no capture.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

function digestOf(frame) {
  try {
    if (frame && frame.path) return createHash('sha1').update(readFileSync(frame.path)).digest('hex')
  } catch {}
  return 'meta:' + (frame?.width ?? '?') + 'x' + (frame?.height ?? '?') + ':' + (frame?.app?.bundleId ?? frame?.app?.name ?? '')
}

export function createFrameStream({ capture, intervalMs = 700, onChange = null, now = () => Date.now(), shouldCapture = null } = {}) {
  if (typeof capture !== 'function') throw new TypeError('createFrameStream: capture must be a function')
  let active = false
  let timer = null
  let latest = null
  let lastHash = null
  let inFlight = false
  const stats = { captures: 0, changes: 0, starts: 0, errors: 0 }

  function seed(frame) {
    if (!frame) return
    latest = frame
    lastHash = digestOf(frame)
  }

  async function sample() {
    if (!active || inFlight) return
    if (typeof shouldCapture === 'function' && shouldCapture() === false) return
    inFlight = true
    try {
      const frame = await capture()
      stats.captures++
      if (!active || !frame) return
      const hash = digestOf(frame)
      if (hash !== lastHash) {
        lastHash = hash
        latest = { ...frame, t: now() }
        stats.changes++
        try { onChange?.(latest) } catch {}
      }
    } catch { stats.errors++ } finally { inFlight = false }
  }

  function schedule() {
    if (!active) return
    timer = setTimeout(async () => {
      timer = null
      if (!active) return
      await sample()
      schedule()
    }, Math.max(50, intervalMs))
    timer.unref?.()
  }

  return {
    start(seedFrame = null) {
      if (active) { if (seedFrame) seed(seedFrame); return }
      active = true
      stats.starts++
      if (seedFrame) seed(seedFrame)
      schedule()
    },
    stop() {
      active = false
      if (timer) { clearTimeout(timer); timer = null }
    },
    async sampleNow() { return sample() },
    get active() { return active },
    get latest() { return latest },
    get stats() { return { ...stats } },
  }
}
