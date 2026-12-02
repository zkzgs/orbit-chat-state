import { test, expect } from '@playwright/test'

// new-api / OpenAI 兼容中转站的视频任务: 任务 ID 可能是 id / task_id, request_id 只是追踪号,
// 状态用 queued/in_progress/succeeded/completed, 结果 url 在顶层。确保查询用对 ID、认对状态。
for (const url of ['/index.html', '/vue-app/dist/index.html']) {
  test(url + ' 视频轮询兼容 new-api 任务 ID 与顶层结果', async ({ page }) => {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { requestNativeMedia } =
        await import('/vue-app/src/api/native-media.js')
      const original = setTimeout
      window.setTimeout = ((
        work: TimerHandler,
        delay?: number,
        ...args: unknown[]
      ) => original(work, delay === 3000 ? 1 : delay, ...args)) as typeof setTimeout
      const settings = {
        imageProvider: 'xai',
        imageBaseUrl: 'https://api.test/v1',
        imageApiKey: 'test',
      }
      const config = {
        provider: 'xai',
        mediaType: 'video',
        model: 'grok-imagine-video',
        videoDuration: 5,
        videoResolution: '720p',
        count: 1,
      }
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          headers: { 'content-type': 'application/json' },
        })

      // 场景一: id 与 request_id 同时存在, 应查询 id 而不是 request_id。
      const calls1: string[] = []
      let n1 = 0
      const first = await requestNativeMedia(
        async (endpoint: string) => {
          calls1.push(endpoint)
          n1 += 1
          if (n1 === 1)
            return json({ id: 'video_x', request_id: 'req_trace', status: 'queued' })
          if (n1 === 2) return json({ id: 'video_x', status: 'in_progress', progress: 40 })
          return json({
            id: 'video_x',
            status: 'succeeded',
            url: '/v1/videos/video_x/content',
            seconds: 5,
          })
        },
        settings,
        config,
        'test',
        [],
        new AbortController().signal,
      )

      // 场景二: 仅返回 task_id, 顶层绝对 url, completed 状态。
      const calls2: string[] = []
      let n2 = 0
      const second = await requestNativeMedia(
        async (endpoint: string) => {
          calls2.push(endpoint)
          n2 += 1
          if (n2 === 1) return json({ task_id: 't1', status: 'queued' })
          return json({ task_id: 't1', status: 'completed', url: 'https://cdn.test/x.mp4' })
        },
        settings,
        config,
        'test',
        [],
        new AbortController().signal,
      )

      // 场景三(真实中转站): 完成时 video.url 指向另一个文件 id, 应改用任务 id 的 content 地址。
      const calls3: string[] = []
      let n3 = 0
      const third = await requestNativeMedia(
        async (endpoint: string) => {
          calls3.push(endpoint)
          n3 += 1
          if (n3 === 1) return json({ request_id: 'task_abc' })
          if (n3 === 2) return json({ status: 'in_progress', progress: 30 })
          return json({
            status: 'done',
            progress: 100,
            video: { url: '/v1/videos/file_zzz/content', duration: 1 },
          })
        },
        settings,
        config,
        'test',
        [],
        new AbortController().signal,
      )

      return {
        calls1,
        src1: first.images[0]?.src,
        auth1: first.images[0]?.responseMeta?.requiresAuth,
        calls2,
        src2: second.images[0]?.src,
        auth2: second.images[0]?.responseMeta?.requiresAuth,
        src3: third.images[0]?.src,
        auth3: third.images[0]?.responseMeta?.requiresAuth,
      }
    })
    expect(result.calls1.some((u) => u.includes('req_trace'))).toBe(false)
    expect(result.calls1[1]).toContain('/v1/videos/video_x')
    expect(result.src1).toBe('https://api.test/v1/videos/video_x/content')
    expect(result.auth1).toBe(true)
    expect(result.calls2[1]).toContain('/v1/videos/t1')
    expect(result.src2).toBe('https://cdn.test/x.mp4')
    // 完成时 video.url 是 file_zzz, 但下载地址应基于任务 id task_abc。
    expect(result.src3).toBe('https://api.test/v1/videos/task_abc/content')
    expect(result.src3).not.toContain('file_zzz')
    expect(result.auth3).toBe(true)
  })
}
