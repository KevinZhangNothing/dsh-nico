import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function extractLayoutSwift() {
  const src = readFileSync(fileURLToPath(new URL('../native/bubble.swift', import.meta.url)), 'utf8')
  const a = src.indexOf('// <button-layout>')
  const b = src.indexOf('// </button-layout>')
  assert.ok(a >= 0 && b > a, 'button layout block markers missing')
  return src.slice(a, b + '// </button-layout>'.length)
}

// Compile ONLY the pure layout function (extracted from bubble.swift) with
// imported AppKit and run it: verifies the real Swift numbers, not a regex.
const harness = [
  'import Foundation',
  'import AppKit',
  extractLayoutSwift(),
  'let cases: [(CGFloat, CGFloat, Double?, Double?)] = [',
  '  (180, 189, 90, 20), (179.55, 189, 89.8, 20), (176, 189, 88, 20), (204, 189, 102, 20), (1000, 800, 500, 20),',
  '  (300, 200, 60, 10), (300, 200, 280, 10), (120, 189, 60, 20), (180, 189, nil, nil), (180, 80, 90, 70),',
  ']',
  'var bad = 0',
  'for (w, h, hx, hy) in cases {',
  '  let f = nicoButtonLayout(width: w, height: h, headX: hx, headY: hy)',
  '  let l = f.refreshX, r = f.newX',
  '  print("case", w, h, hx ?? -1, hy ?? -1, "->", f.refreshX, f.newX, f.y, "refreshW", f.refreshW, "newW", f.newW)',
  '  if hx != nil && w >= 8 * 2 + f.refreshW + f.newW + 2 * 2 {',
  '    let cx = min(max(CGFloat(hx!), 8 + f.refreshW), w - 8 - f.newW)',
  '    let leftInner = cx - (f.refreshX + f.refreshW)',
  '    let rightInner = f.newX - cx',
  '    let sym = abs(leftInner - rightInner) < 0.001',
  '    let inside = f.refreshX >= 8 && f.newX + f.newW <= w - 8 + 0.001 && f.newX >= f.refreshX + f.refreshW - 0.001',
  '    print("   leftInner", leftInner, "rightInner", rightInner, "symmetric", sym, "inside", inside)',
  '    if !(sym && inside) { bad += 1 }',
  '  } else {',
  '    if !(f.refreshX == 8 && abs(f.newX - (w - 8 - f.newW)) < 0.001) { print("   corner fallback mismatch"); bad += 1 }',
  '  }',
  '  if f.y < 4 - 0.001 || f.y + f.newH > h - 4 + 0.001 { print("   y out of bounds"); bad += 1 }',
  '}',
  'print("BAD", bad)',
  'exit(bad == 0 ? 0 : 1)',
].join('\n')

test('real Swift layout: both buttons stay inside the narrow character window and are symmetric about the head centre', { timeout: 200000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-button-layout-'))
  writeFileSync(join(dir, 'main.swift'), harness)
  const out = join(dir, 'layout-check')
  const c = spawnSync('swiftc', ['-O', '-swift-version', '5', join(dir, 'main.swift'), '-o', out], { encoding: 'utf8' })
  assert.equal(c.status, 0, 'layout harness must compile: ' + (c.stderr || '').slice(0, 400))
  const r = spawnSync(out, [], { encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 0, 'layout invariants failed:\n' + r.stdout + '\n' + r.stderr)
  assert.match(r.stdout, /BAD 0/)
  // Print the real default-window case for evidence: equal inner gaps despite widths 74 vs 62.
  assert.match(r.stdout, /case 180\.0 189\.0 90\.0 20\.0 -> 8\.0 98\.0/)
})
