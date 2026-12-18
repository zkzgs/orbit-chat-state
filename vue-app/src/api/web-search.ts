import { joinWebSearchPath } from '../utils/proxy-url'
import { requestToolChat } from './image-agent.js'
import type { AgentStep } from '../types/models'

export const WEB_SEARCH_RESULT_COUNT = 5
const SEARCH_TIMEOUT_MS = 20000
const READ_TIMEOUT_MS = 20000
const WEB_SEARCH_MAX_ROUNDS = 6

type Source = { url: string; title: string }
type ToolCall = {
  id: string
  type?: string
  function: { name: string; arguments: string }
}
type WebToolOutput = {
  content: string
  sources: Source[]
}

export function isExternalWebSearch(settings: {
  chatWebSearch?: boolean
  chatWebSearchMode?: string
}) {
  return (
    Boolean(settings?.chatWebSearch) && settings?.chatWebSearchMode === 'module'
  )
}

function normalizeModuleUrl(value: string) {
  const raw = String(value || '')
    .trim()
    .replace(/\/+$/, '')
  if (!raw)
    throw new Error('尚未配置联网服务地址，请在设置 → 对话策略中填写')
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('联网服务地址无效，请在设置 → 对话策略中检查')
  }
  if (!['http:', 'https:'].includes(parsed.protocol))
    throw new Error('联网服务地址只支持 HTTP 或 HTTPS')
  return raw
}

export function validateWebSearchModuleUrl(value: string) {
  normalizeModuleUrl(value)
}

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
}

export interface WebPageResult {
  url: string
  title: string
  content: string
  truncated: boolean
  note?: string
}

function sanitizeResults(payload: unknown, limit = WEB_SEARCH_RESULT_COUNT) {
  const list = (payload as { results?: unknown })?.results
  const results: WebSearchResult[] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(list) ? list : []) {
    const url = typeof item?.url === 'string' ? item.url.trim() : ''
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    results.push({
      title: String(item?.title || url)
        .trim()
        .slice(0, 200),
      url,
      snippet: String(item?.snippet || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400),
    })
    if (results.length >= limit) break
  }
  return results
}

function sanitizePage(payload: unknown, fallbackUrl: string): WebPageResult {
  const data = (payload || {}) as Record<string, unknown>
  const url =
    typeof data.url === 'string' && /^https?:\/\//i.test(data.url)
      ? data.url
      : fallbackUrl
  return {
    url,
    title: String(data.title || url)
      .trim()
      .slice(0, 200),
    content: String(data.content || '')
      .trim()
      .slice(0, 12000),
    truncated: Boolean(data.truncated),
    ...(typeof data.note === 'string' && data.note.trim()
      ? { note: data.note.trim().slice(0, 300) }
      : {}),
  }
}

async function moduleRequest(
  settings: {
    webSearchModuleUrl?: string
  },
  path: string,
  init: RequestInit,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  timeoutMessage: string,
) {
  const baseUrl = normalizeModuleUrl(settings?.webSearchModuleUrl || '')
  const endpoint = joinWebSearchPath(baseUrl, path)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const abort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  try {
    let response: Response
    try {
      // 联网模块自带跨域响应，必须直连；不能跟随全局 API 代理转发，
      // 否则本机模块地址会被发到远端代理，或与对话接口的代理配置互相干扰。
      response = await fetch(endpoint, { ...init, signal: controller.signal })
    } catch (error) {
      if (signal?.aborted) throw error
      if (timedOut) throw new Error(timeoutMessage)
      throw new Error('无法连接联网服务，请检查地址或服务是否已启动')
    }
    if (!response.ok) {
      let message = `联网服务返回 HTTP ${response.status}`
      try {
        const payload = (await response.json()) as {
          error?: { message?: string }
        }
        if (payload?.error?.message) message = String(payload.error.message)
      } catch {
        /* 非 JSON 错误响应时使用状态码 */
      }
      throw new Error(message)
    }
    try {
      return await response.json()
    } catch {
      throw new Error('联网服务返回格式不正确')
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export async function fetchWebSearchResults(
  settings: {
    webSearchModuleUrl?: string
  },
  query: string,
  signal?: AbortSignal,
  limit = WEB_SEARCH_RESULT_COUNT,
): Promise<WebSearchResult[]> {
  const count = Math.min(
    10,
    Math.max(1, Math.round(Number(limit) || WEB_SEARCH_RESULT_COUNT)),
  )
  const payload = await moduleRequest(
    settings,
    'search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: query, count }),
    },
    signal,
    SEARCH_TIMEOUT_MS,
    '联网搜索超时，请检查联网服务',
  )
  return sanitizeResults(payload, count)
}

export async function fetchWebPage(
  settings: {
    webSearchModuleUrl?: string
  },
  url: string,
  signal?: AbortSignal,
): Promise<WebPageResult> {
  const target = String(url || '').trim()
  if (!/^https?:\/\//i.test(target)) throw new Error('链接地址无效')
  const payload = await moduleRequest(
    settings,
    'read',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target }),
    },
    signal,
    READ_TIMEOUT_MS,
    '读取网页超时，请检查联网服务',
  )
  return sanitizePage(payload, target)
}

export async function checkWebSearchModule(
  settings: { webSearchModuleUrl?: string },
  signal?: AbortSignal,
) {
  const payload = (await moduleRequest(
    settings,
    'health',
    { method: 'GET', cache: 'no-store' },
    signal,
    8000,
    '连接联网服务超时',
  )) as { ok?: boolean; service?: string; provider?: string }
  if (!payload?.ok || payload.service !== 'orbit-web-search')
    throw new Error('该地址不是 Orbit 联网服务')
  return payload
}

export const WEB_SEARCH_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        '搜索互联网获取最新、实时或不确定的信息。根据用户意图生成简洁有效的搜索词；可以换用不同关键词多次搜索，必要时再打开结果网页核对。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词，尽量准确、简洁',
          },
          count: {
            type: 'integer',
            minimum: 1,
            maximum: 10,
            description: '返回结果数量，默认 5',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_url',
      description:
        '打开一个网页并读取正文。用户给出链接，或需要核对搜索结果网页的具体内容时使用。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '完整的 http 或 https 链接',
          },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
]

export const WEB_SEARCH_TOOL_PROMPT =
  '【联网工具】你可以使用 web_search 搜索网页、使用 read_url 阅读网页正文。是否需要联网由你判断：问题涉及最新消息、当前日期或时间、实时数据，或者你不确定的事实时，请先调用 web_search 查询；需要时可以换关键词再次搜索，或打开结果中的链接核对细节。搜索前先理解用户意图，生成准确的关键词，关键词直接围绕用户问题，不要添加无关词语；结果足够时不要反复换语言重复搜索。工具返回的编号 [n] 是来源编号，引用资料时请在回答中标注对应编号；不要把摘要当成全文，不要引用明显无关的结果，也不要编造没有获取到的信息。如果工具失败或没有结果，如实说明。不要向用户描述工具调用过程或技术细节。'

export function appendWebSearchToolPrompt<T extends { role?: string; content?: unknown }>(
  messages: T[],
) {
  const next = [...messages]
  const first = next[0]
  if (first?.role === 'system' && typeof first.content === 'string')
    next[0] = { ...first, content: `${first.content}\n\n${WEB_SEARCH_TOOL_PROMPT}` }
  else next.unshift({ role: 'system', content: WEB_SEARCH_TOOL_PROMPT } as T)
  return next
}

function parseToolArgs(raw: unknown) {
  try {
    const value = JSON.parse(String(raw || '{}'))
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error || '未知错误')
}

export function createWebSearchToolRunner(
  settings: { webSearchModuleUrl?: string },
  signal: AbortSignal | undefined,
  onStatus?: (activity: { status: string; prompt: string } | null) => void,
) {
  const sources: Source[] = []
  const sourceNumbers = new Map<string, number>()
  function registerSource(url: string, title: string) {
    const existing = sourceNumbers.get(url)
    if (existing) {
      const source = sources[existing - 1]
      if (source && title && source.title === source.url) source.title = title
      return existing
    }
    sources.push({ url, title: title || url })
    const number = sources.length
    sourceNumbers.set(url, number)
    return number
  }
  async function run(call: ToolCall): Promise<WebToolOutput> {
    const name = call?.function?.name
    const args = parseToolArgs(call?.function?.arguments)
    if (name === 'web_search') {
      const query = String(args.query || '').trim()
      if (!query) return { content: '工具执行失败: 缺少搜索关键词', sources: [] }
      onStatus?.({ status: '正在联网搜索', prompt: query })
      try {
        const results = await fetchWebSearchResults(
          settings,
          query,
          signal,
          typeof args.count === 'number' ? args.count : WEB_SEARCH_RESULT_COUNT,
        )
        if (!results.length)
          return {
            content: `搜索“${query}”没有获取到可用结果。不要编造实时信息，必要时请如实向用户说明。`,
            sources: [],
          }
        const lines = results.map((item) => {
          const number = registerSource(item.url, item.title)
          return [
            `[${number}] ${item.title}`,
            `链接: ${item.url}`,
            ...(item.snippet ? [`摘要: ${item.snippet}`] : []),
          ].join('\n')
        })
        return {
          content: `搜索“${query}”得到以下结果（[n] 是来源编号，引用资料时请在回答中标注）：\n\n${lines.join('\n\n')}`,
          sources: [],
        }
      } catch (error) {
        if (signal?.aborted) throw error
        return {
          content: `联网搜索失败: ${errorMessage(error)}。请如实告知用户，不要编造搜索结果。`,
          sources: [],
        }
      }
    }
    if (name === 'read_url') {
      const url = String(args.url || '').trim()
      if (!/^https?:\/\//i.test(url))
        return { content: '工具执行失败: 链接地址无效', sources: [] }
      onStatus?.({ status: '正在读取网页', prompt: url })
      try {
        const page = await fetchWebPage(settings, url, signal)
        const number = registerSource(page.url, page.title)
        const lines = [
          `[${number}] ${page.title}`,
          `链接: ${page.url}`,
          ...(page.note ? [`说明: ${page.note}`] : []),
          ...(page.truncated ? ['（正文较长，已截断）'] : []),
          '',
          page.content || '（页面没有可读取的正文）',
        ]
        return { content: lines.join('\n'), sources: [] }
      } catch (error) {
        if (signal?.aborted) throw error
        return {
          content: `读取网页失败: ${errorMessage(error)}。请如实告知用户，不要编造网页内容。`,
          sources: [],
        }
      }
    }
    return { content: `工具执行失败: 未知工具 ${name || ''}`.trim(), sources: [] }
  }
  return {
    tools: WEB_SEARCH_TOOLS,
    prompt: WEB_SEARCH_TOOL_PROMPT,
    run,
    getSources: () => [...sources],
  }
}

function withFinalRoundInstruction<T extends { role?: string; content?: unknown }>(
  messages: T[],
) {
  const next = [...messages]
  const first = next[0]
  if (first?.role === 'system' && typeof first.content === 'string')
    next[0] = {
      ...first,
      content: `${first.content}\n\n本轮工具调用次数已用完，请直接根据已有信息回答用户，不要再调用工具。`,
    } as T
  return next
}

export async function runWebSearchChat(
  fetchApi: (
    endpoint: string,
    options?: RequestInit,
    proxyConfig?: any,
    onSent?: () => void,
  ) => Promise<Response>,
  settings: Record<string, unknown>,
  messages: any[],
  signal: AbortSignal,
  onChunk?: (content: string, reasoning: string) => void,
  onStatus?: (activity: { status: string; prompt: string } | null) => void,
  onSteps?: (steps: AgentStep[]) => void,
) {
  const runner = createWebSearchToolRunner(
    settings as { webSearchModuleUrl?: string },
    signal,
    onStatus,
  )
  const working: any[] = appendWebSearchToolPrompt(messages)
  const steps: AgentStep[] = []
  const emitSteps = () =>
    onSteps?.(
      steps.map((step) => ({
        ...step,
      })),
    )
  let extraSources: Source[] = []
  let usage: Record<string, number> | undefined
  for (let round = 0; round < WEB_SEARCH_MAX_ROUNDS; round++) {
    if (signal.aborted)
      throw signal.reason instanceof Error
        ? signal.reason
        : new DOMException('已暂停生成', 'AbortError')
    if (round > 0) onStatus?.({ status: '正在思考', prompt: '' })
    const last = round === WEB_SEARCH_MAX_ROUNDS - 1
    const result = (await requestToolChat(
      fetchApi,
      settings,
      last ? withFinalRoundInstruction(working) : working,
      signal,
      onChunk
        ? (content: string, reasoning: string, toolCalls?: unknown[]) => {
            // 工具调用前的中间文字会在下一轮被重置, 避免把中间内容当成最终回答。
            if (!toolCalls?.length) {
              if (content || reasoning) onStatus?.(null)
              onChunk(content, reasoning)
            }
          }
        : undefined,
      last ? [] : WEB_SEARCH_TOOLS,
    )) as {
      content: string
      reasoning: string
      tool_calls: ToolCall[]
      sources?: Source[]
      usage?: Record<string, number>
    }
    if (result.usage) {
      usage ||= {}
      for (const [key, value] of Object.entries(result.usage))
        if (typeof value === 'number') usage[key] = (usage[key] || 0) + value
    }
    extraSources = mergeWebSearchSources(extraSources, result.sources)
    if (!result.tool_calls.length) {
      onStatus?.(null)
      return {
        content: result.content,
        reasoning: result.reasoning,
        sources: mergeWebSearchSources(runner.getSources(), extraSources),
        ...(usage ? { usage } : {}),
      }
    }
    if (last) {
      onStatus?.(null)
      if (result.content) {
        return {
          content: result.content,
          reasoning: result.reasoning,
          sources: mergeWebSearchSources(runner.getSources(), extraSources),
          ...(usage ? { usage } : {}),
        }
      }
      throw new Error('已达到本轮联网工具调用上限')
    }
    if (onChunk) onChunk('', '')
    working.push({
      role: 'assistant',
      content: result.content || null,
      ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
      tool_calls: result.tool_calls,
    })
    for (const call of result.tool_calls) {
      const name = call.function?.name || ''
      const args = parseToolArgs(call.function?.arguments)
      const prompt =
        name === 'web_search'
          ? String(args.query || '').trim()
          : name === 'read_url'
            ? String(args.url || '').trim()
            : ''
      steps.push({
        type: 'tool_call',
        name,
        prompt,
        toolCallId: call.id || '',
      })
      emitSteps()
      const output = await runner.run(call)
      working.push({
        role: 'tool',
        tool_call_id: call.id,
        content: output.content,
      })
    }
    onStatus?.({ status: '正在思考', prompt: '' })
  }
  throw new Error('已达到本轮联网工具调用上限')
}

export function mergeWebSearchSources(
  first: { url: string; title: string }[],
  second?: { url: string; title: string }[],
) {
  const merged = [...(first || [])]
  for (const item of second || [])
    if (item?.url && !merged.some((entry) => entry.url === item.url))
      merged.push(item)
  return merged
}
