// Pure descriptors for the brain-related settings shown in the Nico settings
// tab (lib/client.js renders them). Kept host-free so both the browser bundle
// and node tests can use them.
export const BRAIN_MODE_OPTIONS = [
  { value: '', label: '默认（drive：可点击/输入）' },
  { value: 'drive', label: 'drive：合成键鼠（需要前台）' },
  { value: 'background', label: 'background：只用辅助功能，不动鼠标' },
  { value: 'dry-run', label: 'dry-run：只演示不执行' },
  { value: 'guide', label: 'guide：只指示不执行' },
]
export const BRAIN_EFFORT_PLACEHOLDER = 'none'
export function brainModeOptions(current) {
  const v = String(current ?? '')
  const rows = BRAIN_MODE_OPTIONS.slice()
  if (!rows.some((r) => r.value === v)) rows.push({ value: v, label: v + '（未知）' })
  return rows
}
