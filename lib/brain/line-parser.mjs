// Incremental line parser: feed streaming text chunks, get commands the
// moment their newline arrives. A reply ends at the done command; a rejected
// command stops the rest of its reply (later lines assume it ran).
import { parseLine } from './grammar.mjs'

export class LineParser {
  constructor(opts = {}) {
    this.opts = opts
    this.buffer = ''
    this.done = false
    this.rejected = false
  }

  _parse(line) {
    const raw = String(line).replace(/\r$/, '')
    if (!raw.trim()) return null
    if (this.done) return { kind: 'ignored', raw: raw.trim(), reason: 'after-done' }
    if (this.rejected) return { kind: 'ignored', raw: raw.trim(), reason: 'after-rejected' }
    const p = parseLine(raw, this.opts)
    if (!p) return null
    if (p.kind === 'rejected') this.rejected = true
    else if (p.kind === 'command' && p.verb === 'done') this.done = true
    return p
  }

  feed(chunk) {
    this.buffer += String(chunk ?? '')
    const out = []
    let i
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i)
      this.buffer = this.buffer.slice(i + 1)
      const p = this._parse(line)
      if (p) out.push(p)
    }
    return out
  }

  flush() {
    const out = []
    if (this.buffer.length) {
      const p = this._parse(this.buffer)
      this.buffer = ''
      if (p) out.push(p)
    }
    return out
  }
}
