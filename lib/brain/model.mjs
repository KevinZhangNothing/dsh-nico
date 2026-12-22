// Planner adapters: turn the configured reasoning route into plan() callbacks
// for runTask. The standalone daemon (and the host, when an endpoint can be
// resolved) uses an OpenAI-compatible streaming endpoint with vision; if only
// the host llm service is available it streams through ctx.llm.stream().
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildPlannerMessages } from './prompt.mjs'
import { streamChatCompletion } from './openai-stream.mjs'

function home() { return process.env.NICO_HOME || homedir() }

export function readRouteSettings(file = join(home(), '.dsh', 'nico', 'settings.json')) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const r = raw?.reasoning || raw?.values?.reasoning || null
    if (r && (r.provider || r.model)) return { provider: r.provider || 'nothing-llm', model: r.model || '' }
  } catch {}
  return { provider: process.env.NICO_BRAIN_PROVIDER || 'nothing-llm', model: process.env.NICO_BRAIN_MODEL || '' }
}

// Read one credential from ~/.dsh/.credentials.yaml (refs: NAME: value).
export function readCredential(name, file = join(home(), '.dsh', '.credentials.yaml')) {
  if (!name) return null
  if (process.env[name]) return process.env[name]
  try {
    const lines = readFileSync(file, 'utf8').split('\n')
    let inRefs = false
    for (const ln of lines) {
      if (/^refs:/.test(ln)) { inRefs = true; continue }
      if (inRefs && ln.trim() !== '' && !/^\s/.test(ln)) break
      if (!inRefs) continue
      const m = ln.match(new RegExp('^\\s{2}' + name + ':\\s*(\\S.*)\\s*$'))
      if (m) return m[1].trim()
    }
  } catch {}
  return null
}

// Resolve the baseURL / apiKeyEnv the host profile configured for a provider.
export function readEndpointFromProfiles(provider, profilesDir = join(home(), '.dsh', 'profiles')) {
  if (process.env.NICO_BRAIN_BASE_URL) return { baseUrl: process.env.NICO_BRAIN_BASE_URL, apiKeyEnv: process.env.NICO_BRAIN_API_KEY_ENV || null }
  const files = [
    join(profilesDir, 'desktop', 'cordis.patch.yml'),
    join(profilesDir, 'desktop', 'cordis.yml'),
    join(profilesDir, 'headless', 'cordis.patch.yml'),
  ]
  for (const f of files) {
    if (!existsSync(f)) continue
    let lines
    try { lines = readFileSync(f, 'utf8').split('\n') } catch { continue }
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s+)([\w.-]+):\s*(#.*)?$/)
      if (!m || m[2] !== provider) continue
      const indent = m[1].length
      let baseUrl = null
      let apiKeyEnv = null
      for (let j = i + 1; j < lines.length; j++) {
        const ln = lines[j]
        if (!ln.trim() || ln.trim().startsWith('#')) continue
        const ind = ln.match(/^\s*/)[0].length
        if (ind <= indent) break
        const bm = ln.match(/^\s*(?:baseURL|baseUrl|base_url):\s*(\S+)/)
        if (bm && !baseUrl) baseUrl = bm[1].replace(/^['"]|['"]$/g, '')
        const km = ln.match(/^\s*(?:apiKeyEnv|apiKeyEnvVar):\s*(\S+)/)
        if (km && !apiKeyEnv) apiKeyEnv = km[1].replace(/^['"]|['"]$/g, '')
      }
      if (baseUrl || apiKeyEnv) return { baseUrl, apiKeyEnv }
    }
  }
  return null
}

function withImage(messages, frame) {
  if (!frame || !frame.path) return messages
  let buf
  try { buf = readFileSync(frame.path) } catch { return messages }
  if (!buf.length) return messages
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'user') return messages
  const url = 'data:image/jpeg;base64,' + buf.toString('base64')
  return [
    ...messages.slice(0, -1),
    { role: 'user', content: [{ type: 'text', text: last.content }, { type: 'image_url', image_url: { url } }] },
  ]
}

// OpenAI-compatible planner (vision capable when the model supports it).
export function createOpenAiPlanner({ baseUrl, apiKey, model, maxTokens = 1024, reasoningEffort = process.env.NICO_BRAIN_REASONING || 'none', useImages = true, fetchImpl = null } = {}) {
  if (!model) throw new Error('planner: no model configured')
  return function plan({ task, frame, app, elements, history, signal, installedApps }) {
    const messages = buildPlannerMessages({ task, frame, app, elements, history, installedApps })
    const withImg = useImages && frame && frame.path ? withImage(messages, frame) : messages
    const out = streamChatCompletion({
      baseUrl, apiKey, model, messages: withImg, maxTokens, reasoningEffort,
      ...(fetchImpl ? { fetchImpl } : {}),
      signal,
    })
    return out
  }
}

// Host planner: stream through the DSH llm service. Text only (DSH image
// blocks require attachment refs); the element table and app info are given
// as text so coordinate commands still work.
export function createHostPlanner({ llm, provider, model, maxTokens = 1024 } = {}) {
  if (!llm || typeof llm.stream !== 'function') throw new Error('host planner: llm service unavailable')
  const toBlocks = (messages) => messages.map((m) => ({
    role: m.role === 'system' ? 'developer' : m.role,
    content: [{ type: 'text', text: String(m.content ?? '') }],
  }))
  return function plan({ task, frame, app, elements, history, signal, installedApps }) {
    const messages = toBlocks(buildPlannerMessages({ task, frame, app, elements, history, installedApps }))
    return (async function* () {
      const stream = llm.stream({ provider, model, messages, maxTokens, signal })
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') yield chunk.text
        else if (chunk.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error') {
            const err = new Error('planner finish: ' + (chunk.reason?.failure?.message || 'model error'))
            throw err
          }
          if (kind === 'aborted') return
        }
      }
    })()
  }
}

// Build a planner from the saved route (host or daemon). Returns null if no
// usable model is configured; callers then fall back to the DSH session path.
export function createPlannerForRoute({ route = readRouteSettings(), llm = null, fetchImpl = null, useImages = true, reasoningEffort = undefined } = {}) {
  if (!route || !route.model) return null
  const provider = route.provider || 'nothing-llm'
  const ep = readEndpointFromProfiles(provider)
  if (ep && ep.baseUrl) {
    const apiKey = readCredential(ep.apiKeyEnv) || process.env.NICO_BRAIN_API_KEY || ''
    try {
      return createOpenAiPlanner({ baseUrl: ep.baseUrl, apiKey, model: route.model, useImages, ...(reasoningEffort ? { reasoningEffort } : {}), ...(fetchImpl ? { fetchImpl } : {}) })
    } catch { /* fall through to host planner */ }
  }
  if (llm) {
    try { return createHostPlanner({ llm, provider, model: route.model }) } catch { return null }
  }
  return null
}

// One-shot text completion over the OpenAI-compatible SSE endpoint, used for
// fast judgments (risk classification / task completion). Returns plain text.
export function createOpenAiComplete({ baseUrl, apiKey, model, maxTokens = 160, reasoningEffort = 'none', fetchImpl = null } = {}) {
  if (!model) throw new Error('complete: no model configured')
  return async function complete({ system, user, signal } = {}) {
    const messages = [
      ...(system ? [{ role: 'system', content: String(system) }] : []),
      { role: 'user', content: String(user ?? '') },
    ]
    let text = ''
    for await (const chunk of streamChatCompletion({
      baseUrl, apiKey, model, messages, maxTokens, reasoningEffort, signal,
      ...(fetchImpl ? { fetchImpl } : {}),
    })) {
      text += chunk
      if (text.length > 2000) break
    }
    return text
  }
}

// Build a "complete" function from the saved route (same resolution as the
// planner: profile endpoint + credentials, else the host llm service).
export function createCompleterForRoute({ route = readRouteSettings(), llm = null, fetchImpl = null, fetchModel = null } = {}) {
  if (!route || !route.model) return null
  const provider = route.provider || 'nothing-llm'
  const ep = readEndpointFromProfiles(provider)
  if (ep && ep.baseUrl) {
    const apiKey = readCredential(ep.apiKeyEnv) || process.env.NICO_BRAIN_API_KEY || ''
    try { return createOpenAiComplete({ baseUrl: ep.baseUrl, apiKey, model: fetchModel || route.model, ...(fetchImpl ? { fetchImpl } : {}) }) } catch { return null }
  }
  if (llm && typeof llm.stream === 'function') {
    return async function complete({ system, user, signal } = {}) {
      const messages = [
        ...(system ? [{ role: 'developer', content: [{ type: 'text', text: String(system) }] }] : []),
        { role: 'user', content: [{ type: 'text', text: String(user ?? '') }] },
      ]
      let text = ''
      for await (const chunk of llm.stream({ provider, model: fetchModel || route.model, messages, maxTokens: 160, signal })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        if (text.length > 2000) break
      }
      return text
    }
  }
  return null
}