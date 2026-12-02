import { isHtmlResponse, readApiJson, readApiText, requestErrorMessage } from './request-error.js'

export function nativeEndpoint(base, suffix, provider) {
  const url = new URL(base)
  let path = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/(?:images|videos)\/(?:generations|edits)$/, '')
    .replace(/\/models(?:\/.*)?$/, '')
  if (!path) path = provider === 'gemini' ? '/v1beta' : '/v1'
  url.pathname = path + suffix
  return url.href
}

// 不同中转站/供应商用不同字段返回任务 ID, 按可查询性排序取第一个。
// 注意 request_id 可能只是请求追踪号, 放到最后, 避免拿它去查询导致 "Task not found"。
export function nativeTaskId(payload) {
  if (!payload || typeof payload !== 'object') return ''
  return (
    payload.task_id ||
    payload.id ||
    payload.video?.id ||
    payload.request_id ||
    ''
  )
}

// 提交响应里已经是最终结果时不再轮询。
export function nativeHasMediaResult(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (payload.video?.url || payload.video?.id) return true
  if (Array.isArray(payload.data) && payload.data.length) return true
  if (Array.isArray(payload.candidates) && payload.candidates.length) return true
  return false
}

const NATIVE_DONE = ['succeeded', 'completed', 'success', 'done']
const NATIVE_FAILED = ['failed', 'expired', 'cancelled', 'canceled', 'error']

export function nativeMediaRequest(
  settings,
  config,
  prompt,
  references,
  extensionUrl = '',
) {
  const provider = config.provider || settings.imageProvider
  const video = config.mediaType === 'video'
  if (provider === 'gemini') {
    if (video) throw new Error('Gemini 原生图片接口不支持视频')
    const parts = prompt ? [{ text: prompt }] : []
    for (const reference of references) {
      const match = reference.data.match(/^data:([^;]+);base64,(.*)$/s)
      if (!match) throw new Error('Gemini 参考图需要 Base64 图片')
      parts.push({ inlineData: { mimeType: match[1], data: match[2] } })
    }
    const imageConfig = {}
    if (config.ratio && config.ratio !== 'auto')
      imageConfig.aspectRatio = config.ratio
    if (config.sizeMode !== 'auto' && config.resolution)
      imageConfig.imageSize = config.resolution.toUpperCase()
    return {
      endpoint: nativeEndpoint(
        settings.imageBaseUrl,
        `/models/${encodeURIComponent(config.model.replace(/^models\//, ''))}:generateContent`,
        provider,
      ),
      body: {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
        },
      },
    }
  }
  // prompt 可以留空, 但字段本身要照常发送, 与官方请求结构保持一致。
  const body = {
    model: config.model,
    prompt: (prompt || '').replace(
      /\[image (\d+)\]/g,
      (_, number) => `<IMAGE_${Number(number) - 1}>`,
    ),
  }
  if (video && extensionUrl) {
    // 续写: 源视频作为 video.url, duration 是新增时长, 画面由提示词延续。
    if (config.videoDuration) body.duration = config.videoDuration
    body.video = { url: extensionUrl }
    return {
      endpoint: nativeEndpoint(
        settings.imageBaseUrl,
        '/videos/extensions',
        provider,
      ),
      body,
    }
  }
  if (config.ratio && config.ratio !== 'auto')
    body.aspect_ratio = config.ratio
  if (video) {
    body.duration = config.videoDuration || 8
    body.resolution = config.videoResolution || '720p'
    body.generate_audio = config.videoAudio !== false
    // 参考图可按用途标记首帧/尾帧; 未标记的多图仍走 reference_images。
    const firstFrame = references.find((item) => item.role === 'first_frame')
    const lastFrame = references.find((item) => item.role === 'last_frame')
    const plain = references.filter(
      (item) => item !== firstFrame && item !== lastFrame,
    )
    const implicitFirst = !firstFrame && plain.length === 1
    if (firstFrame) body.image = { url: firstFrame.data }
    else if (implicitFirst) body.image = { url: plain[0].data }
    if (plain.length && !implicitFirst)
      body.reference_images = plain.map((item) => ({ url: item.data }))
    if (lastFrame) body.last_frame = { url: lastFrame.data }
  } else {
    body.n = config.countMode === 'parallel' ? 1 : config.count
    body.response_format = 'b64_json'
    if (config.sizeMode !== 'auto' && config.resolution)
      body.resolution = config.resolution.toLowerCase()
    if (references.length === 1)
      body.image = { type: 'image_url', url: references[0].data }
    else if (references.length)
      body.images = references.map((item) => ({
        type: 'image_url',
        url: item.data,
      }))
  }
  return {
    endpoint: nativeEndpoint(
      settings.imageBaseUrl,
      video
        ? '/videos/generations'
        : references.length
          ? '/images/edits'
          : '/images/generations',
      provider,
    ),
    body,
  }
}

export function mediaAudit(value, key = '') {
  if (
    typeof value === 'string' &&
    (value.startsWith('data:') || ['data', 'b64_json'].includes(key)) &&
    value.length > 200
  )
    return `[媒体正文已独立缓存, ${value.length} 个字符]`
  if (Array.isArray(value)) return value.map((item) => mediaAudit(item))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        mediaAudit(item, name),
      ]),
    )
  return value
}

export async function listGeminiModels(fetchApi, settings, signal) {
  const result = []
  let token = ''
  do {
    const url = new URL(
      nativeEndpoint(settings.imageBaseUrl, '/models', 'gemini'),
    )
    url.searchParams.set('pageSize', '100')
    if (token) url.searchParams.set('pageToken', token)
    const response = await fetchApi(
      url.href,
      { headers: { 'x-goog-api-key': settings.imageApiKey }, signal },
      settings,
    )
    const payload = await readApiJson(response, settings.proxyEnabled)
    result.push(
      ...(payload.models || []).map((model) =>
        model.name.replace(/^models\//, ''),
      ),
    )
    token = payload.nextPageToken || ''
  } while (token)
  return result
}

export async function requestNativeMedia(
  fetchApi,
  settings,
  config,
  prompt,
  references,
  signal,
  onPhase,
  onSent,
  onRemote,
  extensionUrl = '',
) {
  const provider = config.provider || settings.imageProvider
  const request = nativeMediaRequest(
    settings,
    config,
    prompt,
    references,
    extensionUrl,
  )
  const headers = {
    'Content-Type': 'application/json',
    ...(provider === 'gemini'
      ? { 'x-goog-api-key': settings.imageApiKey }
      : { Authorization: `Bearer ${settings.imageApiKey}` }),
  }
  const events = []
  async function send(endpoint, init) {
    const response = await fetchApi(
      endpoint,
      { ...init, headers, signal },
      settings,
      init.method === 'POST' ? onSent : undefined,
    )
    onPhase?.('parsing')
    const raw = await readApiText(response, settings.proxyEnabled)
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      payload = { error: { message: raw.slice(0, 500) || '接口未返回 JSON' } }
    }
    const upstream = {
      endpoint,
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: mediaAudit(payload),
      receivedAt: Date.now(),
    }
    events.push(upstream)
    if (!response.ok || payload.error || isHtmlResponse(response, raw)) {
      const error = new Error(
        requestErrorMessage(response, raw, settings.proxyEnabled, payload.error?.message),
      )
      error.upstream = { responses: events }
      error.upstreamResponse = error.upstream
      throw error
    }
    return payload
  }
  onPhase?.(references.length ? 'uploading' : 'waiting')
  let payload = await send(request.endpoint, {
    method: 'POST',
    body: JSON.stringify(request.body),
  })
  // 异步任务: 没直接拿到结果、且响应带任务 ID 时轮询状态。
  let taskId = ''
  if (!nativeHasMediaResult(payload) && config.mediaType === 'video')
    taskId = nativeTaskId(payload)
  if (taskId) {
    await onRemote?.({ requestId: taskId, response: events[events.length - 1] })
    let notFound = 0
    while (true) {
      onPhase?.('waiting')
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        const abort = () => {
          clearTimeout(timer)
          reject(signal.reason)
        }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort)
          resolve()
        }, 3000)
        signal.addEventListener('abort', abort, { once: true })
      })
      let next
      try {
        next = await send(
          nativeEndpoint(
            settings.imageBaseUrl,
            `/videos/${encodeURIComponent(taskId)}`,
            provider,
          ),
          { method: 'GET' },
        )
      } catch (error) {
        // 个别中转站在任务尚未落库时会短暂返回 404 / Task not found, 前几次继续等。
        if (notFound < 3 && /not found|不存在|404/i.test(error.message)) {
          notFound += 1
          onPhase?.('waiting')
          continue
        }
        throw error
      }
      payload = next
      const status = String(payload.status || '').toLowerCase()
      if (NATIVE_FAILED.includes(status)) {
        const error = new Error(
          payload.error?.message || payload.message || '上游生成失败',
        )
        error.upstream = { responses: events }
        error.upstreamResponse = error.upstream
        throw error
      }
      if (NATIVE_DONE.includes(status) || nativeHasMediaResult(payload)) break
      onPhase?.(
        payload.progress == null
          ? 'waiting'
          : `等待上游中 · ${payload.progress}%`,
      )
    }
  }
  let images
  if (provider === 'gemini') {
    images = (payload.candidates || []).flatMap((candidate) =>
      (candidate.content?.parts || []).flatMap((part) => {
        const image = part.inlineData
        return image?.data && image.mimeType?.startsWith('image/')
          ? [
              {
                src: `data:${image.mimeType};base64,${image.data}`,
                responseMeta: {
                  output_format: image.mimeType.split('/')[1],
                  model: payload.modelVersion,
                },
              },
            ]
          : []
      }),
    )
  } else if (config.mediaType === 'video') {
    // new-api/OpenAI 兼容常在顶层返回 url, xAI 原生在 video.url; 两者都兼容。
    // 关键: 轮询型中转站完成时给的 video.url 常是另一个文件 id (/v1/videos/{file}/content),
    // 用它下载会 404 "Task not found"; 正确地址是 result_url, 即 /v1/videos/{任务id}/content。
    const rawUrl = payload.video?.url || payload.url || ''
    const resolveUrl = (value) =>
      /^https?:\/\//i.test(value) ? value : new URL(value, settings.imageBaseUrl).href
    const relayFileUrl =
      Boolean(taskId) && /^\/v1\/videos\/[^/]+\/content/i.test(rawUrl)
    const fallbackId = taskId || payload.video?.id || payload.id || payload.task_id || ''
    let contentUrl = ''
    try {
      if (rawUrl && !relayFileUrl) contentUrl = resolveUrl(rawUrl)
      else if (fallbackId)
        contentUrl = nativeEndpoint(
          settings.imageBaseUrl,
          `/videos/${encodeURIComponent(fallbackId)}/content`,
          provider,
        )
      else if (rawUrl) contentUrl = resolveUrl(rawUrl)
    } catch {
      contentUrl = rawUrl
    }
    let sameOrigin = false
    try {
      sameOrigin =
        Boolean(contentUrl) &&
        new URL(contentUrl).origin === new URL(settings.imageBaseUrl).origin
    } catch {
      sameOrigin = false
    }
    // `/videos/{id}/content` 是带鉴权的取文件地址, 即使域名判断失败也要带 Key。
    const contentEndpoint = /\/videos\/[^/]+\/content(?:\?|$)/i.test(contentUrl)
    const requiresAuth = Boolean(contentUrl) && (contentEndpoint || sameOrigin)
    images = contentUrl
      ? [
          {
            src: contentUrl,
            responseMeta: {
              mediaType: 'video',
              duration:
                payload.video?.duration ??
                payload.seconds ??
                payload.metadata?.duration,
              output_format: 'mp4',
              ...(requiresAuth ? { requiresAuth: true } : {}),
            },
          },
        ]
      : []
  } else {
    images = (payload.data || [])
      .map((image) => {
        const mime =
          image.mime_type ||
          (image.b64_json?.startsWith('iVBOR')
            ? 'image/png'
            : image.b64_json?.startsWith('UklGR')
              ? 'image/webp'
              : 'image/jpeg')
        return {
          src: image.b64_json
            ? `data:${mime};base64,${image.b64_json}`
            : image.url,
          responseMeta: {
            ...mediaAudit(image),
            output_format: image.output_format || mime.split('/')[1],
          },
        }
      })
      .filter((item) => item.src)
  }
  const upstream = { responses: events }
  if (!images.length) {
    const error = new Error(
      payload.promptFeedback?.blockReason ||
        payload.candidates?.[0]?.finishMessage ||
        payload.candidates?.[0]?.finishReason ||
        '接口没有返回生成结果',
    )
    error.upstream = upstream
    error.upstreamResponse = upstream
    throw error
  }
  return {
    images,
    upstream,
    meta: {
      provider,
      model: payload.model || payload.modelVersion || config.model,
      source: request.endpoint,
      requestType:
        config.mediaType === 'video'
          ? extensionUrl
            ? 'extend'
            : 'video'
          : references.length
            ? 'edit'
            : 'generation',
      usage: payload.usage || payload.usageMetadata,
      upstreamResponse: upstream,
      apiResponse: mediaAudit(payload),
      requestLog: {
        endpoint: request.endpoint,
        method: 'POST',
        contentType: 'application/json',
        body: mediaAudit(request.body),
      },
    },
  }
}
