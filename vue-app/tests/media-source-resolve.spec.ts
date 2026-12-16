import { expect, test, type Page } from '@playwright/test'

// 浅色模式下尺寸弹窗的选中项应该是浅色底, 不能沿用深色主题的深灰底。
for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(version + ' 浅色尺寸弹窗选中项为浅色底', async ({ page }) => {
    await page.goto(url + '#/image')
    await expect(page.locator('#imageView')).toBeVisible()
    const background = await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light'
      const button = document.querySelector(
        '.size-mode-tabs button[data-size-mode="auto"]',
      ) as HTMLElement
      button.classList.add('active')
      return getComputedStyle(button).backgroundColor
    })
    expect(background).toBe('rgb(255, 255, 255)')
  })
}

// 相对取文件地址必须按生图接口根地址补全, 不能变成 file:///...。
test('HTML 相对视频地址按接口根地址补全并带鉴权', async ({ page }) => {
  const seen: { url: string; authorization: string | null }[] = []
  await page.route('https://video.test/**', async (route, request) => {
    seen.push({
      url: request.url(),
      authorization: request.headers()['authorization'] || null,
    })
    await route.fulfill({
      status: 200,
      body: 'OK',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.goto('/index.html#/image')
  await expect(page.locator('#imageView')).toBeVisible()
  const result = await page.evaluate(async () => {
    const globals = (0, eval)(
      '({ state, resourceFetch, imageStorage })',
    ) as {
      state: { settings: Record<string, unknown> }
      resourceFetch: (s: string, o?: RequestInit) => Promise<Response>
      imageStorage: { bindImage: (el: Element, v: string, t?: boolean) => void }
    }
    globals.state.settings.imageApiKey = 'sk-test'
    globals.state.settings.proxyEnabled = false
    globals.state.settings.imageBaseUrl = 'https://video.test/v1'
    await globals.resourceFetch('/v1/videos/rel/content')
    const video = document.createElement('video')
    document.body.appendChild(video)
    globals.imageStorage.bindImage(video, '/v1/videos/rel2/content', true)
    await new Promise((resolve) => setTimeout(resolve, 400))
    return { videoSrc: video.src }
  })
  expect(result.videoSrc).toMatch(/^blob:/)
  expect(seen).toEqual([
    {
      url: 'https://video.test/v1/videos/rel/content',
      authorization: 'Bearer sk-test',
    },
    {
      url: 'https://video.test/v1/videos/rel2/content',
      authorization: 'Bearer sk-test',
    },
  ])
})

// Vue 版从本地库读出的相对地址在渲染时也要补全成绝对地址。
test('Vue 已有相对视频地址在渲染时补全并带鉴权', async ({ page }) => {
  const seen: { url: string; authorization: string | null }[] = []
  await page.route('https://video.test/**', async (route, request) => {
    seen.push({
      url: request.url(),
      authorization: request.headers()['authorization'] || null,
    })
    await route.fulfill({
      status: 200,
      body: 'OK',
      headers: {
        'access-control-allow-origin': '*',
        'content-type': 'video/mp4',
      },
    })
  })
  await page.route('**/__seed_relative_video', (route) =>
    route.fulfill({ body: '<html></html>', contentType: 'text/html' }),
  )
  await page.goto('/__seed_relative_video')
  await page.evaluate(async () => {
    localStorage.setItem(
      'orbit-chat-state-v1',
      JSON.stringify({
        settings: {
          demoMode: false,
          imageBaseUrl: 'https://video.test/v1',
          imageApiKey: 'sk-test',
          proxyEnabled: false,
        },
      }),
    )
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('orbit-chat-images-v1', 2)
      request.onupgradeneeded = () => {
        for (const name of ['generations', 'image-assets', 'image-thumbnails'])
          if (!request.result.objectStoreNames.contains(name))
            request.result.createObjectStore(name, { keyPath: 'id' })
      }
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('generations', 'readwrite')
        const store = tx.objectStore('generations')
        store.clear()
        store.put({
          id: 'video-1',
          type: 'image',
          src: '/v1/videos/job/content',
          mediaType: 'video',
          hasBlob: false,
          createdAt: 1,
          responseMeta: { mediaType: 'video', requiresAuth: true },
        })
        store.put({
          id: 'batch-1',
          type: 'generation-batch',
          batchId: 'batch-1',
          taskId: '',
          config: { model: 'test', count: 1, size: '1280x720' },
          imageIds: ['video-1'],
          referenceImageIds: [],
          imageCount: 1,
          prompt: '视频',
          createdAt: 1,
          startedAt: 1,
          durationMs: 1,
        })
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }
      request.onerror = () => reject(request.error)
    })
  })
  await page.goto('/vue-app/dist/index.html#/image')
  await expect(page.locator('#imageView')).toBeVisible()
  await expect
    .poll(() => seen.length, { timeout: 10_000 })
    .toBeGreaterThan(0)
  expect(seen[0]).toEqual({
    url: 'https://video.test/v1/videos/job/content',
    authorization: 'Bearer sk-test',
  })
})
