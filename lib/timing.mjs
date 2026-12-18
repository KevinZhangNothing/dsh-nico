// Per-turn voice timing: marks are milliseconds since the recording began.
// One JSON line per turn is appended to ~/.dsh/nico/timing.jsonl:
//   at (wall-clock start), up, rec-done, stt-done, dsh-start, dsh-first,
//   dsh-done, tts-start, tts-playing, tts-done + ok / viaEarly / earlyStats.
// 'dsh-first' is the first real DSH run event (run-start is local and skipped).
// The point is to see where the wait goes before optimising (freefall's six
// clocks + replay benchmarks are the model for this).
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { NICO_DIR } from './paths.mjs'

export const TIMING_FILE = join(NICO_DIR, 'timing.jsonl')

export function createTurnTiming(now = () => Date.now()) {
  const t0 = now()
  const at = new Date(t0).toISOString()
  const marks = {}
  return {
    at,
    marks,
    // First write wins: a repeated stage name keeps the first occurrence.
    mark(name) { if (marks[name] === undefined) marks[name] = Math.max(0, now() - t0) },
    data(extra = {}) { return { at, ...marks, ...extra } },
  }
}

export function appendTiming(data, file = TIMING_FILE) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(data) + '\n')
    return true
  } catch { return false }
}
