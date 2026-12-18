import { isHtmlResponse, readApiChunk, readApiJson, readRequestError } from './request-error.js'
import { parseDsmlToolCalls, stripDsmlMarkup } from '../utils/tool-call-markup.js'

export function agentImageFields(
  provider = 'openai',
  models = [],
  currentModel = '',
) {
  const select = (key, label, values, value = values[0]) => ({
    key,
    label,
    value,
    options: values.map((item) => ({
      value: item,
      label:
        {
          auto: '自动',
          low: key === 'moderation' ? '宽松' : '低',
          medium: '中',
          high: '高',
          xhigh: '极高',
          max: '最高',
          standard: '标准, DALL-E',
          hd: 'HD, DALL-E',
          opaque: '不透明',
          transparent: '透明',
          png: 'PNG',
          jpeg: 'JPEG',
          webp: 'WebP',
          gif: 'GIF',
          svg: 'SVG',
        }[item] || item,
    })),
  })
  const number = (key, label, value, min, max) => ({
    key,
    label,
    value,
    min,
    max,
  })
  /** @type {Array<{ key: string, label: string, value: string | number, options?: { value: string, label: string }[], min?: number, max?: number }>} */
  const fields = [
    select(
      'sizeMode',
      '尺寸方式',
      provider === 'openai' ? ['auto', 'ratio', 'custom'] : ['auto', 'ratio'],
    ),
    select(
      'resolution',
      '分辨率',
      provider === 'xai' ? ['1K', '1.5K', '2K'] : ['1K', '2K', '4K'],
    ),
    select('ratio', '比例', [
      'auto',
      '1:1',
      '3:2',
      '2:3',
      '16:9',
      '9:16',
      '4:3',
      '3:4',
      '21:9',
    ]),
  ]
  const availableModels = [
    ...new Set([currentModel, ...models].filter(Boolean)),
  ]
  if (availableModels.length)
    fields.unshift(
      select(
        'model',
        '模型',
        availableModels,
        currentModel || availableModels[0],
      ),
    )
  const sizeMode = fields.find((field) => field.key === 'sizeMode')
  sizeMode.options = sizeMode.options.map((item) => ({
    ...item,
    label: { auto: '自动', ratio: '按比例', custom: '自定义宽高' }[item.value],
  }))
  if (provider === 'openai')
    fields.push(
      number('width', '宽度 (px)', 1024, 16, 3840),
      number('height', '高度 (px)', 1024, 16, 3840),
      select('quality', '质量', [
        'auto',
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'standard',
        'hd',
      ]),
      select('reasoningEffort', '思考', ['auto', 'low', 'medium', 'high']),
      select('format', '格式', ['png', 'jpeg', 'webp', 'gif', 'svg']),
      number('compression', '输出压缩 (%)', 0, 0, 100),
      select('background', '输出透明度', ['auto', 'opaque', 'transparent']),
      select('moderation', '审核', ['auto', 'low']),
    )
  fields.push(number('count', '数量', 1, 1, 10))
  return fields
}

/** @returns {Record<string, string | number>} */
export function resolveAgentImageOptions(
  provider,
  values = {},
  models = [],
  currentModel = '',
) {
  // 不接收接口和底层提交策略; 模型仅限当前接口可用值。
  const options = {
    width: 1024,
    height: 1024,
    quality: 'auto',
    reasoningEffort: 'auto',
    format: 'png',
    compression: 0,
    background: 'auto',
    moderation: 'auto',
  }
  for (const field of agentImageFields(provider, models, currentModel)) {
    const value = values[field.key] ?? field.value
    if (
      field.options
        ? !field.options.some((item) => item.value === value)
        : !Number.isInteger(value) || value < field.min || value > field.max
    )
      throw new Error(`生图参数“${field.label}”无效`)
    options[field.key] = value
  }
  return options
}

function configuredImageTool(tool, provider, models, currentModel) {
  const fields = agentImageFields(provider, models, currentModel)
  return {
    ...tool,
    function: {
      ...tool.function,
      description:
        tool.function.description +
        ' 自行决定本次 image_options, 不沿用工作区参数; model 只能从用户配置的可用模型中选择。',
      parameters: {
        ...tool.function.parameters,
        properties: {
          ...tool.function.parameters.properties,
          image_options: {
            type: 'object',
            description:
              '当次生图参数。sizeMode=auto 时不指定尺寸; ratio 按比例和分辨率, custom 按宽高。只填写当前接口和模型支持的参数值。',
            properties: Object.fromEntries(
              fields.map((field) => [
                field.key,
                field.options
                  ? {
                      type: 'string',
                      enum: field.options.map((item) => item.value),
                      description: field.label,
                    }
                  : {
                      type: 'integer',
                      minimum: field.min,
                      maximum: field.max,
                      description: field.label,
                    },
              ]),
            ),
            required: fields.map((field) => field.key),
            additionalProperties: false,
          },
        },
        required: [...tool.function.parameters.required, 'image_options'],
      },
    },
  }
}

const imageTool = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      '按用户要求生成或编辑图片。使用当前生图接口配置。参考图只能从当前对话提供的图片 ID 中选择。',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: '完整图片提示词, 按参考图片顺序使用 [image 1] 等标记',
        },
        reference_image_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '需要作为参考的图片 ID, 无参考图时传空数组',
        },
      },
      required: ['prompt', 'reference_image_ids'],
      additionalProperties: false,
    },
  },
}

const retryTool = {
  type: 'function',
  function: {
    name: 'retry_image',
    description:
      '由对话模型判断重试本轮失败或效果不符的图片任务, 沿用原参考图, 生图参数按当前策略选择。',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        tool_call_id: {
          type: 'string',
          description:
            '原样填写本轮工具结果中的 retry_tool_call_id, 不要使用 taskId 或图片 ID。只在本次用户消息的工具流程内有效。',
        },
        prompt: {
          type: 'string',
          description: '重试的完整图片提示词, 可根据结果修正',
        },
      },
      required: ['tool_call_id', 'prompt'],
      additionalProperties: false,
    },
  },
}

export function chatReasoningMessages(messages, settings) {
  if (settings.chatSendReasoning) return messages
  return messages.map(({ reasoning_content, ...message }) => message)
}


function parsePartialToolArgs(raw) {
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : {}
  } catch {}
  const match = String(raw).match(/"prompt"\s*:\s*"((?:\\.|[^"\\])*)"/)
  if (!match) return {}
  try {
    return { prompt: JSON.parse(`"${match[1]}"`) }
  } catch {
    return {}
  }
}

export function closeAbandonedAgentSteps(conversations, now = Date.now()) {
  let changed = false
  for (const conversation of conversations || []) {
    for (const message of conversation.messages || []) {
      for (const step of message.steps || []) {
        if (step.type === 'waiting' && !step.endedAt) {
          step.endedAt = now
          step.error = '页面刷新后无法继续上次生图'
          changed = true
        }
      }
    }
  }
  return changed
}

export function agentStepTitle(step) {
  if (step.type === 'thinking') return '思考'
  if (step.type === 'tool_call') {
    if (step.name === 'web_search') return '联网搜索'
    if (step.name === 'read_url') return '读取网页'
    return '调用 ' + (step.name || 'generate_image')
  }
  if (step.type === 'retry') return '重试生图'
  if (step.type === 'waiting') {
    const retry = step.name === 'retry_image' || step.retry
    if (step.endedAt)
      return step.error
        ? retry
          ? '重试已中断'
          : '生图已中断'
        : retry
          ? '已重试'
          : '已生成'
    return retry ? '正在重试图片' : '正在生成图片'
  }
  if (step.type === 'image')
    return step.error && !(step.imageIds || []).length ? '生图失败' : '生成的图片'
  if (step.type === 'summary') return '回复'
  return step.type || ''
}

export function agentWaitSeconds(step, now = Date.now()) {
  if (!step?.startedAt) return 0
  return Math.max(0, Math.round(((step.endedAt || now) - step.startedAt) / 1000))
}

// 只发送所选联网方式对应的字段; 是否支持由上游判断, 报错原样显示。
// 外部模块方式由客户端先搜索再把结果注入上下文, 不向上游发送联网参数。
export function applyWebSearch(body, settings) {
  if (!settings.chatWebSearch) return body
  const mode = settings.chatWebSearchMode
  if (mode === 'module') return body
  if (mode === 'web_search' || mode === 'deepseek')
    body.tools = [
      ...(body.tools || []),
      ...(mode === 'web_search'
        ? [{ type: 'web_search' }]
        : [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]),
    ]
  else body.web_search_options = {}
  return body
}

// Responses 接口: 把 Chat Completions 请求体转换为 /responses 请求体。
export function toResponsesBody(body) {
  const { messages, tools, web_search_options, reasoning_effort, ...rest } = body
  const input = []
  const instructions = []
  for (const message of messages) {
    if (message.role === 'system' && typeof message.content === 'string') {
      instructions.push(message.content)
      continue
    }
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: message.content,
      })
      continue
    }
    const content =
      typeof message.content === 'string'
        ? message.content
        : (message.content || []).map((part) =>
            part.type === 'image_url'
              ? { type: 'input_image', image_url: part.image_url.url }
              : part.type === 'file'
                ? { type: 'input_file', ...part.file }
                : {
                    type: message.role === 'assistant' ? 'output_text' : 'input_text',
                    text: part.text,
                  },
          )
    if (content?.length) input.push({ role: message.role, content })
    for (const call of message.tool_calls || [])
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })
  }
  // Responses 没有 web_search_options, 参数方式改用 web_search 工具。
  const list = [
    ...(tools || []).map((tool) =>
      tool.type === 'function' ? { type: 'function', ...tool.function } : tool,
    ),
    ...(web_search_options ? [{ type: 'web_search' }] : []),
  ]
  return {
    ...rest,
    ...(instructions.length ? { instructions: instructions.join('\n\n') } : {}),
    input,
    ...(list.length ? { tools: list } : {}),
    ...(reasoning_effort
      ? { reasoning: { effort: reasoning_effort, summary: 'auto' } }
      : {}),
  }
}

// 把 Responses 结果转换为 Chat Completions 的 message 结构。
export function fromResponsesOutput(response) {
  const message = { content: '', reasoning_content: '', tool_calls: [], annotations: [] }
  for (const item of response?.output || []) {
    if (item.type === 'message')
      for (const part of item.content || []) {
        message.content += part.text || ''
        message.annotations.push(...(part.annotations || []))
      }
    if (item.type === 'reasoning')
      message.reasoning_content += (item.summary?.length ? item.summary : item.content || [])
        .map((part) => part.text || '')
        .join('')
    if (item.type === 'function_call')
      message.tool_calls.push({
        id: item.call_id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments || '' },
      })
  }
  return { choices: [{ message }], error: response?.error }
}

// 把 Responses 流式事件转换为 Chat Completions 的 delta 结构, 无关事件返回 null。
export function fromResponsesEvent(event) {
  const delta = (value) => ({ choices: [{ delta: value }] })
  const type = event?.type
  if (type === 'response.output_text.delta') return delta({ content: event.delta })
  if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta')
    return delta({ reasoning_content: event.delta })
  if (type === 'response.output_text.annotation.added')
    return delta({ annotations: [event.annotation] })
  if (type === 'response.output_item.added' && event.item?.type === 'function_call')
    return delta({
      tool_calls: [
        {
          index: event.output_index,
          id: event.item.call_id,
          type: 'function',
          function: { name: event.item.name, arguments: event.item.arguments || '' },
        },
      ],
    })
  if (type === 'response.function_call_arguments.delta')
    return delta({ tool_calls: [{ index: event.output_index, function: { arguments: event.delta } }] })
  if (type === 'response.completed')
    return delta({ annotations: fromResponsesOutput(event.response).choices[0].message.annotations })
  if (type === 'error') return { error: { message: event.message || event.error?.message || '对话请求失败' } }
  if (type === 'response.failed' || type === 'response.incomplete')
    return { error: { message: event.response?.error?.message || event.response?.incomplete_details?.reason || '对话请求失败' } }
  return null
}

// 收集 url_citation 注释, 按 url 去重。
export function addUrlCitations(sources, annotations) {
  for (const item of Array.isArray(annotations) ? annotations : []) {
    const cite = item?.type === 'url_citation' ? item.url_citation || item : null
    const url = typeof cite?.url === 'string' ? cite.url : ''
    if (/^https?:\/\//i.test(url) && !sources.some((source) => source.url === url))
      sources.push({ url, title: String(cite.title || url) })
  }
  return sources
}

/**
 * @param {any} fetchApi
 * @param {any} settings
 * @param {any[]} messages
 * @param {AbortSignal} signal
 * @param {any} [onChunk]
 * @param {any[]} [tools]
 */
export async function requestToolChat(
  fetchApi,
  settings,
  messages,
  signal,
  onChunk,
  tools = [imageTool],
) {
  const body = {
    model: settings.chatModel,
    messages: chatReasoningMessages(messages, settings),
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    stream: Boolean(onChunk),
  }
  if (settings.reasoningEffort && settings.reasoningEffort !== 'auto')
    body.reasoning_effort = settings.reasoningEffort
  applyWebSearch(body, settings)
  const responses = settings.chatApiFormat === 'responses'
  const response = await fetchApi(
    settings.chatBaseUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.chatApiKey}`,
      },
      body: JSON.stringify(responses ? toResponsesBody(body) : body),
      signal,
    },
    settings,
  )
  if (!response.ok || isHtmlResponse(response))
    throw new Error(await readRequestError(response, settings.proxyEnabled))
  let content = '',
    rawContent = '',
    reasoning = ''
  let usage
  let serverToolCalls
  let dsmlCalls = []
  const calls = new Map()
  const sources = []
  function consume(message, delta = false) {
    addUrlCitations(sources, message?.annotations)
    if (Array.isArray(message?.server_tool_calls) && message.server_tool_calls.length)
      serverToolCalls = message.server_tool_calls
    const text =
      typeof message?.content === 'string'
        ? message.content
        : (message?.content || []).map((part) => part.text || '').join('')
    rawContent += text
    reasoning +=
      message?.reasoning_content ||
      message?.reasoning_text ||
      (typeof message?.reasoning === 'string' ? message.reasoning : '') ||
      ''
    const parsed = parseDsmlToolCalls(rawContent)
    content = parsed.content
    if (parsed.calls.length) dsmlCalls = parsed.calls
    for (const [index, call] of (message?.tool_calls || []).entries()) {
      const key = call.index ?? index
      const previous = calls.get(key) || {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' },
      }
      if (call.id) previous.id = call.id
      if (call.type) previous.type = call.type
      if (call.function?.name)
        previous.function.name = delta
          ? previous.function.name + call.function.name
          : call.function.name
      if (call.function?.arguments)
        previous.function.arguments = delta
          ? previous.function.arguments + call.function.arguments
          : call.function.arguments
      calls.set(key, previous)
    }
    onChunk?.(
      stripDsmlMarkup(rawContent),
      stripDsmlMarkup(reasoning),
      [...calls.values(), ...dsmlCalls],
    )
  }
  if (
    response.headers.get('content-type')?.includes('text/event-stream') &&
    response.body
  ) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = '',
      done = false
    const line = (value) => {
      if (!value.trim().startsWith('data:')) return
      const data = value.trim().slice(5).trim()
      if (data === '[DONE]') {
        done = true
        return
      }
      if (!data) return
      let payload
      try {
        payload = JSON.parse(data)
      } catch {
        return
      }
      if (responses) payload = fromResponsesEvent(payload)
      if (!payload) return
      if (payload.error)
        throw new Error(payload.error.message || '对话请求失败')
      if (payload.usage) usage = payload.usage
      consume(
        payload.choices?.[0]?.delta || payload.choices?.[0]?.message,
        true,
      )
    }
    try {
      while (!done) {
        const next = await readApiChunk(reader, settings.proxyEnabled)
        buffer += decoder.decode(next.value, { stream: !next.done })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''
        for (const item of lines) {
          line(item)
          if (done) break
        }
        if (next.done) {
          if (buffer.trim() && !done) line(buffer)
          break
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } else {
    let payload = await readApiJson(response, settings.proxyEnabled)
    if (responses) payload = fromResponsesOutput(payload)
    if (payload.error) throw new Error(payload.error.message || '对话请求失败')
    if (payload.usage) usage = payload.usage
    consume(payload.choices?.[0]?.message)
  }
  const parsed = parseDsmlToolCalls(rawContent)
  content = parsed.content
  if (parsed.calls.length) dsmlCalls = parsed.calls
  reasoning = stripDsmlMarkup(reasoning)
  const tool_calls = [...calls.values(), ...dsmlCalls]
  if (!content && !reasoning && !tool_calls.length && !serverToolCalls?.length)
    throw new Error('接口没有返回可显示的内容')
  return {
    content,
    reasoning,
    tool_calls,
    sources,
    usage,
    ...(serverToolCalls ? { server_tool_calls: serverToolCalls } : {}),
  }
}

function withFinalRoundInstruction(messages) {
  const next = [...messages]
  const first = next[0]
  if (first?.role === 'system' && typeof first.content === 'string')
    next[0] = {
      ...first,
      content: `${first.content}\n\n本轮工具调用次数已用完，请直接根据已有信息回答用户，不要再调用工具。`,
    }
  return next
}

export async function runImageAgent(options) {
  const messages = [...options.messages]
  const available = new Set(options.imageIds)
  const retryErrors = Boolean(options.settings.imageAgentRetryErrors)
  const retryMismatch = Boolean(
    options.settings.imageAgentRetryMismatch &&
    options.settings.imageAgentPreview,
  )
  // 重试上限只在本地判断, 每次读取当前设置, 不发给模型。
  const currentRetryLimit = (kind) =>
    options.retryLimit?.(kind) ??
    options.settings[kind === 'error' ? 'imageAgentErrorRetryLimit' : 'imageAgentMismatchRetryLimit'] ??
    options.settings.imageAgentRetryLimit ?? 2
  const retryBudget = () =>
    (retryErrors ? currentRetryLimit('error') : 0) +
    (retryMismatch ? currentRetryLimit('mismatch') : 0)
  const allowRetry = retryBudget() > 0
  const autoParameters = Boolean(options.settings.imageAgentAutoParameters)
  const imageModels = [
    ...new Set(
      [options.settings.imageModel, ...(options.imageModels || [])].filter(
        Boolean,
      ),
    ),
  ]
  const imageTools = (allowRetry ? [imageTool, retryTool] : [imageTool]).map(
    (tool) =>
      autoParameters
        ? configuredImageTool(
            tool,
            options.settings.imageProvider,
            imageModels,
            options.settings.imageModel,
          )
        : tool,
  )
  const webSearch = options.webSearch || null
  const webToolNames = new Set(
    (webSearch?.tools || []).map((tool) => tool?.function?.name).filter(Boolean),
  )
  const tools = [...imageTools, ...(webSearch?.tools || [])]
  const attempts = new Map()
  const notRun = new Set()
  const notRunHint = '未执行生图，不可重试，请修正参数后重新调用 generate_image'
  const retries = { error: 0, mismatch: 0 }
  // 上层可能带有前置 system 提示词，合并进同一条 system 消息，避免出现多条 system。
  const leadingSystem =
    messages[0]?.role === 'system' && typeof messages[0].content === 'string'
      ? messages.shift().content
      : ''
  messages.unshift({
    role: 'system',
    content: `只有用户要求生图或改图时才使用 generate_image, 日常聊天直接回答。可引用的当前对话图片 ID: ${[...available].join(', ') || '无'}。工具成功后按返回结果回答, 不要虚构图片链接。${options.settings.imageAgentInstruction ? `\n\n用户补充要求: ${options.settings.imageAgentInstruction}` : ''}`,
  })
  messages[0].content += allowRetry
    ? `\n用户允许你判断是否重试图片任务: 失败后重试${retryErrors ? '允许' : '不允许'}, 效果不符时重试${retryMismatch ? '允许' : '不允许'}。工具返回后仍在同一次用户消息的工具流程中, 可以继续检查结果并调用 retry_image。tool_call_id 必须原样使用工具结果中的 retry_tool_call_id, 不要猜测或使用 taskId、图片 ID。该句柄只在本次流程内有效, 跨用户消息继续改图请引用图片 ID 调用 generate_image。重试沿用原参考图并可修正提示词。不要把重试伪装成 generate_image 新任务; 不可再重试时如实说明。没有结果预览时不要声称检查过画面。`
    : '\n用户未允许本轮图片重试, 不要因生成失败或效果不满自行再次生图。'
  messages[0].content += autoParameters
    ? `\n当前默认生图模型为 ${options.settings.imageModel}。根据用户要求选择每次 image_options, model 只能从用户可用模型列表中选, 重试时也可修正参数。接口、数量提交策略、背景实现策略和请求图片压缩由客户端控制。`
    : '\n生图参数沿用用户的生图工作区配置, 不要自行设置 image_options。'
  messages[0].content +=
    '\n用户一次要求多张图片时, 在同一条回复里返回全部互相独立的 generate_image 调用, 客户端会并发执行; 不要等上一张生成完再调用下一张。' +
    (autoParameters
      ? '同一提示词要多张时也可以在一次调用里用 image_options.count。'
      : '')
  if (webSearch?.prompt) messages[0].content += '\n\n' + webSearch.prompt
  if (leadingSystem) messages[0].content += '\n\n' + leadingSystem
  let used = 0
  const steps = []
  const sources = []
  const emitSteps = () => options.onSteps?.(steps)
  function startTextStep() {
    const step = { type: 'thinking', text: '' }
    steps.push(step)
    emitSteps()
    return step
  }
  function dropIfEmpty(step) {
    if (step?.text) return
    const index = steps.lastIndexOf(step)
    if (index >= 0) steps.splice(index, 1)
  }
  function upsertToolStep(call, index, toolSteps) {
    if (!call?.function?.name) return
    let step = toolSteps.get(index)
    if (!step && call.id) {
      for (const item of toolSteps.values()) {
        if (item.toolCallId === call.id) {
          step = item
          break
        }
      }
    }
    if (!step) {
      step = {
        type: call.function.name === 'retry_image' ? 'retry' : 'tool_call',
        name: call.function.name,
        prompt: '',
        params: {},
        toolCallId: call.id || '',
      }
      steps.push(step)
    }
    if (call.id) step.toolCallId = call.id
    const args = parsePartialToolArgs(call.function.arguments)
    if (args.prompt) step.prompt = args.prompt
    if (typeof args.query === 'string') step.prompt = args.query
    if (typeof args.url === 'string') step.prompt = args.url
    if (args.image_options && typeof args.image_options === 'object')
      step.params = args.image_options
    if (args.tool_call_id) step.retryOf = args.tool_call_id
    toolSteps.set(index, step)
    return step
  }
  const baseRounds = webSearch ? 6 : 5
  let rounds = baseRounds + (allowRetry ? retryBudget() : 0)
  for (let index = 0; index < rounds; index++) {
    rounds = Math.max(rounds, baseRounds + (allowRetry ? retryBudget() : 0))
    if (options.signal.aborted) throw options.signal.reason
    options.onStatus?.({ status: '正在等待对话模型', prompt: '' })
    const textStep = startTextStep()
    const toolSteps = new Map()
    const stream = Boolean(options.onChunk)
    const lastRound = index === rounds - 1
    const requestMessages = lastRound
      ? withFinalRoundInstruction(messages)
      : messages
    const result = await requestToolChat(
      options.fetch,
      options.settings,
      requestMessages,
      options.signal,
      stream
        ? (content, reasoning, toolCalls) => {
            textStep.text = reasoning
            for (const [toolIndex, call] of (toolCalls || []).entries())
              upsertToolStep(call, toolIndex, toolSteps)
            options.onChunk?.(content, reasoning)
            emitSteps()
          }
        : undefined,
      lastRound ? [] : tools,
    )
    for (const source of result.sources)
      if (!sources.some((item) => item.url === source.url)) sources.push(source)
    textStep.text = result.reasoning || textStep.text || ''
    for (const [toolIndex, call] of result.tool_calls.entries())
      upsertToolStep(call, toolIndex, toolSteps)
    dropIfEmpty(textStep)
    if (!result.tool_calls.length) {
      if (result.content) steps.push({ type: 'summary', text: result.content })
      emitSteps()
      return { ...result, sources }
    }
    emitSteps()
    if (index === rounds - 1) throw new Error('已达到本轮图片工具调用上限')
    const assistant = {
      role: 'assistant',
      content: result.content || null,
      ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
      tool_calls: result.tool_calls,
      ...(result.server_tool_calls?.length
        ? { server_tool_calls: result.server_tool_calls }
        : {}),
    }
    const calls = result.tool_calls
    const results = new Array(calls.length)
    const outputs = new Array(calls.length)
    const retryIds = new Array(calls.length)
    const previews = new Array(calls.length)
    messages.push(assistant)
    if (calls.length > 1) {
      let prompt = ''
      try {
        prompt = JSON.parse(calls[0].function.arguments).prompt || ''
      } catch {}
      options.onStatus?.({
        status: `正在并行处理 ${calls.length} 个图片任务`,
        prompt,
      })
    }
    // 同一条回复里互不依赖的生图调用并发执行, 重试在其后按顺序处理。
    let done = 0
    let saveChain = Promise.resolve()
    const saveRound = () => {
      const completed = results.filter(Boolean)
      saveChain = saveChain.then(() =>
        options.onRound({ assistant, results: [...completed] }),
      )
      return saveChain
    }
    const runCall = async (callIndex) => {
      const call = calls[callIndex]
      if (
        webSearch &&
        call.type === 'function' &&
        webToolNames.has(call.function?.name)
      ) {
        const webOutput = await webSearch.run(call)
        results[callIndex] = {
          role: 'tool',
          tool_call_id: call.id,
          content: webOutput.content,
        }
        await saveRound()
        return
      }
      let output
      let retryId
      let retryKind
      let started = false
      let waiting
      const isRetry = call.function?.name === 'retry_image'
      try {
        if (
          call.type !== 'function' ||
          !['generate_image', 'retry_image'].includes(call.function.name)
        )
          throw new Error('未知工具')
        const args = JSON.parse(call.function.arguments)
        if (!args.prompt?.trim()) throw new Error('图片工具参数不完整')
        let ids
        if (isRetry) {
          const previous = attempts.get(args.tool_call_id)
          if (!previous)
            throw new Error(
              notRun.has(args.tool_call_id)
                ? notRunHint
                : '该重试句柄来自之前的消息, 已失效; 如需重做请调用 generate_image, 可引用图片 ID',
            )
          if (previous.hasImages ? !retryMismatch : !retryErrors)
            throw new Error(
              previous.hasImages
                ? '未允许效果不符时重试, 或未开启结果预览'
                : '未允许生图失败后重试',
            )
          retryKind = previous.hasImages ? 'mismatch' : 'error'
          if (retries[retryKind] >= currentRetryLimit(retryKind))
            throw new Error('该图片任务已不可再重试')
          ids = previous.ids
        } else {
          if (used >= 8)
            throw Object.assign(new Error('本轮图片生成次数已达到上限'), {
              noHint: true,
            })
          ids = args.reference_image_ids
        }
        if (!Array.isArray(ids)) throw new Error('图片工具参数不完整')
        if (ids.length > 16 || ids.some((id) => !available.has(id)))
          throw new Error('参考图不属于当前对话或数量超过限制')
        const parameters = autoParameters
          ? resolveAgentImageOptions(
              options.settings.imageProvider,
              args.image_options,
              imageModels,
              options.settings.imageModel,
            )
          : undefined
        if (retryKind) retries[retryKind]++
        else used++
        const attempt = { ids, hasImages: false }
        retryId = isRetry ? args.tool_call_id : call.id
        attempts.set(retryId, attempt)
        if (calls.length === 1)
          options.onStatus?.({
            status: retryKind
              ? `正在重试图片 (${retries[retryKind]}/${currentRetryLimit(retryKind)})`
              : '正在生成图片',
            prompt: args.prompt,
          })
        waiting = {
          type: 'waiting',
          name: call.function.name,
          retry: isRetry,
          startedAt: Date.now(),
        }
        steps.push(waiting)
        emitSteps()
        started = true
        try {
          output = await options.generate(args.prompt, ids, parameters)
        } finally {
          waiting.endedAt = Date.now()
        }
        if (!output) throw new Error('生成任务已中止')
        attempt.hasImages = Boolean(output.imageIds?.length)
        for (const id of output.imageIds || []) available.add(id)
        if (options.settings.imageAgentPreview)
          previews[callIndex] = output.imageIds || []
        steps.push({
          type: 'image',
          imageIds: output.imageIds || [],
          batchId: output.batchId,
          error: output.error || '',
          toolCallId: call.id,
        })
        emitSteps()
        if (calls.length > 1)
          options.onStatus?.({
            status: `已完成 ${++done}/${calls.length} 个图片任务`,
            prompt: '',
          })
        else
          options.onStatus?.({
            status: attempt.hasImages
              ? '图片已生成, 正在整理回复'
              : '图片生成失败, 正在等待对话模型',
            prompt: '',
          })
      } catch (error) {
        if (options.signal.aborted) throw options.signal.reason
        output = { status: 'error', error: error.message, imageIds: [] }
        // 生图前的参数或引用错误没有可重试的任务, 提示模型改用 generate_image。
        if (!started && !isRetry && !error.noHint) {
          notRun.add(call.id)
          output.error += '。' + notRunHint
        }
        if (waiting && !waiting.endedAt) waiting.endedAt = Date.now()
        const last = steps[steps.length - 1]
        if (last?.type !== 'image' || last.toolCallId !== call.id)
          steps.push({
            type: 'image',
            imageIds: [],
            error: error.message,
            toolCallId: call.id,
          })
        else if (!last.imageIds?.length) last.error = error.message
        emitSteps()
      }
      const tool = {
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(output),
      }
      outputs[callIndex] = output
      retryIds[callIndex] = retryId
      results[callIndex] = tool
      // 每次工具完成即保存, 后续对话失败也不会丢失已生成的图片。
      await saveRound()
    }
    const concurrent = []
    const sequential = []
    for (const [callIndex, call] of calls.entries())
      if (call.function?.name === 'retry_image') sequential.push(callIndex)
      else concurrent.push(callIndex)
    await Promise.all(concurrent.map(runCall))
    for (const callIndex of sequential) await runCall(callIndex)
    // 工具结果按调用顺序写回对话, 附带仅本次流程有效的重试句柄。
    for (const [callIndex, call] of calls.entries()) {
      const tool = results[callIndex]
      messages.push(
        allowRetry && retryIds[callIndex]
          ? {
              ...tool,
              content: JSON.stringify({
                ...outputs[callIndex],
                retry_tool_call_id: retryIds[callIndex],
              }),
            }
          : tool,
      )
    }
    const previewIds = previews.flatMap((item) => item || [])
    if (previewIds.length) {
      const content = []
      for (const id of new Set(previewIds)) {
        if (options.signal.aborted) throw options.signal.reason
        try {
          const url = await options.preview(id)
          content.push(
            { type: 'text', text: `生成结果图片 ID: ${id}` },
            { type: 'image_url', image_url: { url } },
          )
        } catch (error) {
          if (options.signal.aborted) throw options.signal.reason
          content.push({
            type: 'text',
            text: `生成结果图片 ID: ${id}, 预览读取失败, 请勿据此重新生成`,
          })
        }
      }
      // 预览只用于本轮检查, 历史仍保存图片 ID 和工具结果。
      messages.push({ role: 'user', content })
    }
  }
  throw new Error('已达到本轮图片工具调用上限')
}

function historyToolResult(result) {
  // 历史轮次的重试句柄和次数已失效, 发送时去掉 (兼容旧数据)。
  if (!result) return result
  try {
    const { retry_tool_call_id, retryRemaining, ...output } = JSON.parse(
      result.content,
    )
    return { ...result, content: JSON.stringify(output) }
  } catch {
    return result
  }
}

export function agentMessages(message) {
  return (message.toolRounds || []).flatMap((round) => [
    round.assistant,
    ...round.assistant.tool_calls.map(
      (call) =>
        historyToolResult(
          round.results.find((item) => item.tool_call_id === call.id),
        ) || {
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({
            status: 'error',
            error: '上次工具调用已中断',
            imageIds: [],
          }),
        },
    ),
  ])
}

export function agentImageIds(message) {
  const ids = []
  for (const round of message.toolRounds || []) {
    for (const call of round.assistant.tool_calls) {
      if (call.function.name !== 'generate_image') continue
      try {
        ids.push(
          ...(JSON.parse(call.function.arguments).reference_image_ids || []),
        )
      } catch {}
    }
    for (const result of round.results) {
      try {
        ids.push(...(JSON.parse(result.content).imageIds || []))
      } catch {}
    }
  }
  return ids
}

export function remapAgentMessage(message, remap) {
  for (const round of message.toolRounds || []) {
    for (const call of round.assistant.tool_calls) {
      if (call.function.name !== 'generate_image') continue
      try {
        const args = JSON.parse(call.function.arguments)
        args.reference_image_ids = remap(args.reference_image_ids)
        call.function.arguments = JSON.stringify(args)
      } catch {}
    }
    for (const result of round.results) {
      try {
        const output = JSON.parse(result.content)
        output.imageIds = remap(output.imageIds)
        result.content = JSON.stringify(output)
      } catch {}
    }
  }
  for (const step of message.steps || []) {
    if (step.imageIds) step.imageIds = remap(step.imageIds)
  }
}
