// 部分模型（如 DeepSeek）在未按结构化 tool_calls 返回时，会把工具调用
// 以 DSML 标记直接写进正文。这里负责把标记从展示文本中移除并还原成工具调用。
const BAR = '[｜|]+'
const OPEN = `<${BAR}\\s*DSML\\s*${BAR}\\s*`
const CLOSE = `<\\/${BAR}\\s*DSML\\s*${BAR}\\s*`
const CALLS_BLOCK_RE = new RegExp(
  `${OPEN}(?:calls|function_calls)\\s*>[\\s\\S]*?${CLOSE}(?:calls|function_calls)\\s*>`,
  'gi',
)
const INVOKE_BLOCK_RE = new RegExp(
  `${OPEN}invoke\\b([^>]*)>[\\s\\S]*?${CLOSE}invoke\\s*>`,
  'gi',
)
const INVOKE_INNER_RE = new RegExp(
  `${OPEN}invoke\\b([^>]*)>([\\s\\S]*?)${CLOSE}invoke\\s*>`,
  'gi',
)
const PARAM_RE = new RegExp(
  `${OPEN}parameter\\b([^>]*)>([\\s\\S]*?)${CLOSE}parameter\\s*>`,
  'gi',
)
const OPEN_CALLS_TAIL_RE = new RegExp(
  `${OPEN}(?:calls|function_calls)\\s*>[\\s\\S]*$`,
  'i',
)
const OPEN_INVOKE_TAIL_RE = new RegExp(
  `${OPEN}invoke\\b[^>]*>[\\s\\S]*$`,
  'i',
)
const ANY_TAG_RE = new RegExp(
  `<\\/?\\s*(?:${BAR}\\s*DSML\\s*${BAR}|DSML\\b)[^>]*>`,
  'gi',
)
const PARTIAL_TAG_RE = /<\/?(?:[｜|]|DSML\b)[^>]*$/i

function hashText(value) {
  let hash = 0
  for (let i = 0; i < value.length; i++)
    hash = (Math.imul(hash, 31) + value.charCodeAt(i)) >>> 0
  return hash.toString(36)
}

function parseAttributes(raw) {
  const attrs = {}
  for (const match of String(raw || '').matchAll(
    /([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  )) {
    attrs[match[1]] = match[2] ?? match[3] ?? ''
  }
  return attrs
}

function parseParameterValue(raw, attrs) {
  const text = String(raw || '')
    .replace(/^\r?\n/, '')
    .replace(/\r?\n$/, '')
    .trim()
  if (String(attrs.string || '').toLowerCase() === 'false') {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  return text
}

function parseInvoke(attrsRaw, body, index) {
  const attrs = parseAttributes(attrsRaw)
  const name = String(attrs.name || '').trim()
  if (!name) return null
  const args = {}
  for (const match of String(body || '').matchAll(PARAM_RE)) {
    const paramAttrs = parseAttributes(match[1])
    const key = String(paramAttrs.name || '').trim()
    if (!key) continue
    args[key] = parseParameterValue(match[2], paramAttrs)
  }
  const serialized = JSON.stringify(args)
  return {
    id: `call_dsml_${index}_${hashText(`${name}\n${serialized}`)}`,
    type: 'function',
    function: { name, arguments: serialized },
  }
}

export function stripDsmlMarkup(text) {
  let value = String(text || '')
  value = value.replace(CALLS_BLOCK_RE, '')
  value = value.replace(INVOKE_BLOCK_RE, '')
  value = value.replace(OPEN_CALLS_TAIL_RE, '')
  value = value.replace(OPEN_INVOKE_TAIL_RE, '')
  value = value.replace(ANY_TAG_RE, '')
  const partial = value.match(PARTIAL_TAG_RE)
  if (partial) value = value.slice(0, partial.index)
  return value.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
}

export function parseDsmlToolCalls(text) {
  const raw = String(text || '')
  const calls = []
  let cleaned = raw.replace(CALLS_BLOCK_RE, (block) => {
    for (const match of block.matchAll(INVOKE_INNER_RE)) {
      const call = parseInvoke(match[1], match[2], calls.length)
      if (call) calls.push(call)
    }
    return ''
  })
  cleaned = cleaned.replace(INVOKE_INNER_RE, (block, attrs, body) => {
    const call = parseInvoke(attrs, body, calls.length)
    if (call) calls.push(call)
    return ''
  })
  return { content: stripDsmlMarkup(cleaned).trim(), calls }
}
