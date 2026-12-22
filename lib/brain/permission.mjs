// Helper permission guidance. The native executor needs three macOS grants
// tied to the process that spawns it (the daemon app in production):
//   Accessibility   -> AX element table, AXPress, value setting
//   Screen Recording-> screenshots used by the planner
//   Input Monitoring-> the listen-only input watch (Esc×2 / human input pause)
// createNativeExecutor().status() reports booleans for all three.
import { spawn } from 'node:child_process'

export const PERMISSION_GUIDE = {
  accessibility: { title: '辅助功能', pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility', hint: '系统设置 → 隐私与安全性 → 辅助功能，勾选 Nico（NicoDaemon / 启动它的应用）' },
  screenRecording: { title: '屏幕录制', pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture', hint: '系统设置 → 隐私与安全性 → 屏幕录制，勾选 Nico' },
  listenEvents: { title: '输入监控', pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent', hint: '系统设置 → 隐私与安全性 → 输入监控，勾选 Nico（用于 Esc 两下停止、动键鼠暂停）' },
}

export function missingPermissions(status, { mode = 'drive' } = {}) {
  if (!status || typeof status !== 'object') return ['accessibility', 'screenRecording', 'listenEvents']
  const missing = []
  if (status.accessibility !== true) missing.push('accessibility')
  if (mode === 'drive' && status.postEvents === false && !missing.includes('accessibility')) missing.push('accessibility')
  if (status.screenRecording !== true) missing.push('screenRecording')
  // Older helpers do not report listenEvents: undefined means unknown, not missing.
  if (status.listenEvents === false) missing.push('listenEvents')
  return missing
}

export function permissionMessage(missing) {
  if (!missing || !missing.length) return ''
  const names = missing.map((k) => PERMISSION_GUIDE[k]?.title || k).join('、')
  const hints = missing.map((k) => PERMISSION_GUIDE[k]?.hint || k).join('；')
  return '需要授权：' + names + '。请在 ' + hints + '。授权后重启 Nico。'
}

export function openPermissionSettings(which, { spawnImpl = spawn } = {}) {
  const g = PERMISSION_GUIDE[which]
  if (!g) return false
  try {
    const child = spawnImpl('open', [g.pane], { stdio: 'ignore', detached: true })
    child.on?.('error', () => {})
    child.unref?.()
    return true
  } catch { return false }
}