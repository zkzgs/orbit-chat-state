import { test, expect, type Page } from '@playwright/test'

const firstPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const secondPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'

function svgImage(color: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="${color}"/></svg>`
}

async function imageBytes(page: Page, selector: string) {
  return page.locator(selector).evaluate(async (image: HTMLImageElement) => {
    if (!image.src) return ''
    const blob = await (await fetch(image.src)).blob()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
  })
}

async function frameMetrics(page: Page, index = 0) {
  return page
    .locator('.message.assistant .markdown-image-frame')
    .nth(index)
    .evaluate((frame) => {
      const rect = frame.getBoundingClientRect()
      const button = frame.querySelector(
        '.markdown-image-refresh',
      ) as HTMLButtonElement
      const buttonRect = button.getBoundingClientRect()
      const status = frame.querySelector(
        '.markdown-image-status',
      ) as HTMLElement
      const image = frame.querySelector('img') as HTMLImageElement
      return {
        classes: frame.className,
        width: rect.width,
        height: rect.height,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        button: {
          left: buttonRect.left,
          top: buttonRect.top,
          right: buttonRect.right,
          bottom: buttonRect.bottom,
          disabled: button.disabled,
          opacity: Number(getComputedStyle(button).opacity),
          pointerEvents: getComputedStyle(button).pointerEvents,
        },
        status: {
          text: status.textContent,
          display: getComputedStyle(status).display,
        },
        image: {
          src: image.src,
          opacity: Number(getComputedStyle(image).opacity),
          naturalWidth: image.naturalWidth,
        },
      }
    })
}

async function chatImageCount(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const request = indexedDB.open('orbit-chat-images-v1')
        request.onerror = () => resolve(-2)
        request.onsuccess = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('chat-images')) {
            db.close()
            resolve(-1)
            return
          }
          const count = db.transaction('chat-images').objectStore('chat-images').count()
          count.onsuccess = () => {
            db.close()
            resolve(count.result)
          }
          count.onerror = () => {
            db.close()
            resolve(-3)
          }
        }
      }),
  )
}

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(`${version} 默认对话视图、标签顺序和默认视图设置`, async ({ page }) => {
    await page.goto(url)
    await expect(page.locator('#chatView')).toBeVisible()
    await expect(page.locator('#imageView')).toBeHidden()
    expect(
      await page
        .locator('.mode-tab')
        .evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.view)),
    ).toEqual(['chat', 'image'])

    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-habits').click()
    await expect(page.locator('#defaultView')).toHaveValue('chat')
    await page.locator('#defaultView').selectOption('image', { force: true })
    await page.locator('#saveSettings').click()
    // 保存默认视图只影响下次进入，不强行切换当前页面。
    await expect(page.locator('#chatView')).toBeVisible()

    await page.goto(url)
    await expect(page.locator('#imageView')).toBeVisible()
    await expect(page.locator('#chatView')).toBeHidden()
    await page.locator('[data-view="chat"]').click()
    await expect(page.locator('#chatView')).toBeVisible()
  })

  test(`${version} 模型下拉 tooltip 显示当前上游 URL 和模型`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: {
            demoMode: true,
            theme: 'dark',
            chatBaseUrl: 'https://chat.upstream.test/v1/',
            chatModel: 'deepseek-flash',
            imageBaseUrl: 'https://image.upstream.test/v1',
            imageModel: 'gpt-image-2',
          },
          conversations: [
            { id: 'a', title: '新对话', createdAt: 1, messages: [] },
          ],
          activeConversationId: 'a',
        }),
      )
    })
    await page.goto(url)
    const quick = page.locator('#chatModelQuick')
    await expect(quick).toHaveAttribute(
      'title',
      'https://chat.upstream.test/v1/deepseek-flash',
    )
    await quick.hover()
    await expect(page.locator('.custom-tooltip')).toContainText(
      'https://chat.upstream.test/v1/deepseek-flash',
    )
    await page.mouse.move(0, 0)
    await quick.fill('next-model')
    await expect(quick).toHaveAttribute(
      'title',
      'https://chat.upstream.test/v1/next-model',
    )
    await quick.fill('deepseek-flash')

    await page.locator('[data-view="image"]').click()
    const imageQuick = page.locator('#imageModelQuick')
    await expect(imageQuick).toHaveAttribute(
      'title',
      'https://image.upstream.test/v1/gpt-image-2',
    )

    await page.locator('#topbarSettings').click()
    await expect(page.locator('#chatModel')).toHaveAttribute(
      'title',
      'https://chat.upstream.test/v1/deepseek-flash',
    )
    await page.locator('#chatModel').fill('settings-model')
    await expect(page.locator('#chatModel')).toHaveAttribute(
      'title',
      'https://chat.upstream.test/v1/settings-model',
    )
    await page.locator('#settings-tab-image').click()
    await expect(page.locator('#imageModel')).toHaveAttribute(
      'title',
      'https://image.upstream.test/v1/gpt-image-2',
    )
    await page.locator('#saveSettings').click()
    await expect(page.locator('#chatModelQuick')).toHaveAttribute(
      'title',
      'https://chat.upstream.test/v1/settings-model',
    )
  })

  test(`${version} 缓存对话外链图片、刷新同步列表与大图，关闭后不写缓存`, async ({
    page,
  }) => {
    let imageRequests = 0
    await page.route('https://static.test/user.png', (route) =>
      route.fulfill({
        body: Buffer.from(firstPng, 'base64'),
        contentType: 'image/png',
        headers: { 'access-control-allow-origin': '*' },
      }),
    )
    await page.route('https://dynamic.test/image.png', (route) => {
      imageRequests += 1
      const body = imageRequests === 1 ? firstPng : secondPng
      return route.fulfill({
        body: Buffer.from(body, 'base64'),
        contentType: 'image/png',
        headers: { 'access-control-allow-origin': '*' },
      })
    })
    await page.route('https://cache.test/v1/chat/completions', (route) =>
      route.fulfill({
        json: {
          choices: [
            {
              message: {
                content: '动态图：![动态图](https://dynamic.test/image.png)',
              },
            },
          ],
        },
      }),
    )
    await page.addInitScript(() => {
      if (localStorage.getItem('orbit-chat-state-v1')) return
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: {
            demoMode: false,
            theme: 'dark',
            chatBaseUrl: 'https://cache.test/v1',
            chatApiKey: 'test-only',
            chatModel: 'test-model',
            chatStream: false,
            cacheChatImages: true,
          },
          contextMode: 'client',
          activeConversationId: 'a',
          conversations: [
            {
              id: 'a',
              title: '图片缓存',
              createdAt: 1,
              messages: [
                {
                  id: 'u0',
                  role: 'user',
                  content: '![用户图](https://static.test/user.png)',
                  imageIds: [],
                  createdAt: 1,
                },
              ],
            },
          ],
        }),
      )
    })
    await page.goto(url)
    await expect(page.locator('.message.user .markdown-inline-image')).toHaveAttribute(
      'src',
      'https://static.test/user.png',
    )
    await expect(
      page.locator('.message.user .markdown-image-refresh'),
    ).toHaveCount(0)
    await page.locator('#messageInput').fill('给我动态图')
    await page.locator('#sendButton').click()
    const assistantImage = page.locator(
      '.message.assistant .markdown-inline-image',
    )
    await expect(assistantImage).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      firstPng,
    )
    expect(imageRequests).toBe(1)
    expect(await chatImageCount(page)).toBe(1)

    // 刷新后从本地 IndexedDB 读取，不再请求动态链接，列表保持同一张图。
    await page.reload()
    await expect(assistantImage).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      firstPng,
    )
    expect(imageRequests).toBe(1)

    // 列表缩略图与查看器共用同一份缓存 Blob。
    await assistantImage.click()
    await expect(page.locator('#chatImageViewer')).toBeVisible()
    await expect.poll(() => imageBytes(page, '#viewerImage')).toBe(firstPng)
    await expect(page.locator('#viewerImage')).toHaveAttribute('src', /^blob:/)

    // 点击角落刷新按钮：重新拉取并同步更新列表和打开中的大图。
    await page
      .locator('.message.assistant .markdown-image-refresh')
      .evaluate((button: HTMLElement) => button.click())
    await expect.poll(() => imageRequests).toBe(2)
    await expect.poll(() => imageBytes(page, '#viewerImage')).toBe(secondPng)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      secondPng,
    )
    await page.locator('#closeImageViewer').click()

    // 关闭缓存：直接显示原链接，不出现刷新按钮，也不新增缓存记录。
    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    await expect(page.locator('#cacheChatImages')).toBeChecked()
    await page.locator('#cacheChatImages').uncheck({ force: true })
    await page.locator('#saveSettings').click()
    await expect(page.locator('.message.assistant .markdown-image-refresh')).toHaveCount(0)
    await expect(assistantImage).toHaveAttribute(
      'src',
      'https://dynamic.test/image.png',
    )
    await expect.poll(() => imageRequests).toBe(3)
    expect(await chatImageCount(page)).toBe(1)

    await page.reload()
    await expect(assistantImage).toHaveAttribute(
      'src',
      'https://dynamic.test/image.png',
    )
    await expect(page.locator('.message.assistant .markdown-image-refresh')).toHaveCount(0)
    expect(await chatImageCount(page)).toBe(1)
  })

  test(`${version} 外链图片缓存和刷新直接访问图片源站，不经过接口代理`, async ({
    page,
  }) => {
    let imageRequests = 0
    let proxyRequests = 0
    await page.route('https://picsum.test/600/400', (route) => {
      imageRequests += 1
      const body = imageRequests === 1 ? firstPng : secondPng
      return route.fulfill({
        body: Buffer.from(body, 'base64'),
        contentType: 'image/png',
        headers: { 'access-control-allow-origin': '*' },
      })
    })
    await page.route('http://proxy.test/proxy', (route) => {
      proxyRequests += 1
      return route.fulfill({ status: 502, body: 'proxy should not be used' })
    })
    await page.addInitScript(() => {
      if (localStorage.getItem('orbit-chat-state-v1')) return
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: {
            theme: 'dark',
            proxyEnabled: true,
            proxyUrl: 'http://proxy.test',
            cacheChatImages: true,
          },
          activeConversationId: 'a',
          conversations: [
            {
              id: 'a',
              title: '代理下的外链图',
              createdAt: 1,
              messages: [
                {
                  id: 'u0',
                  role: 'user',
                  content: '发一张图',
                  imageIds: [],
                  createdAt: 1,
                },
                {
                  id: 'a0',
                  role: 'assistant',
                  content: '![图片](https://picsum.test/600/400)',
                  imageIds: [],
                  createdAt: 2,
                },
              ],
            },
          ],
        }),
      )
    })
    await page.goto(url)
    const assistantImage = page.locator(
      '.message.assistant .markdown-inline-image',
    )
    await expect(assistantImage).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      firstPng,
    )
    expect(imageRequests).toBe(1)
    expect(proxyRequests).toBe(0)
    expect(await chatImageCount(page)).toBe(1)

    await page.reload()
    await expect(assistantImage).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      firstPng,
    )
    expect(imageRequests).toBe(1)
    expect(proxyRequests).toBe(0)

    await page
      .locator('.message.assistant .markdown-image-refresh')
      .click()
    await expect.poll(() => imageRequests).toBe(2)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      secondPng,
    )
    expect(proxyRequests).toBe(0)
    expect(await chatImageCount(page)).toBe(1)

    await page.reload()
    await expect(assistantImage).toHaveAttribute('src', /^blob:/)
    await expect.poll(() => imageBytes(page, '.message.assistant .markdown-inline-image')).toBe(
      secondPng,
    )
    expect(imageRequests).toBe(2)
    expect(proxyRequests).toBe(0)
  })

  test(`${version} 外链图片加载占位、失败提示和刷新按钮位置`, async ({ page }) => {
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve
    })
    let brokenWorks = false
    await page.route('https://slow.test/photo.svg', async (route) => {
      await slowGate
      return route.fulfill({
        body: svgImage('#2563eb'),
        contentType: 'image/svg+xml',
        headers: { 'access-control-allow-origin': '*' },
      })
    })
    await page.route('https://broken.test/missing.png', async (route) => {
      if (!brokenWorks) return route.abort()
      return route.fulfill({
        body: svgImage('#16a34a'),
        contentType: 'image/svg+xml',
        headers: { 'access-control-allow-origin': '*' },
      })
    })
    await page.addInitScript(() => {
      if (localStorage.getItem('orbit-chat-state-v1')) return
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: { theme: 'dark', cacheChatImages: true },
          activeConversationId: 'a',
          conversations: [
            {
              id: 'a',
              title: '占位与失败态',
              createdAt: 1,
              messages: [
                {
                  id: 'u0',
                  role: 'user',
                  content: '发图',
                  imageIds: [],
                  createdAt: 1,
                },
                {
                  id: 'a0',
                  role: 'assistant',
                  content:
                    '![慢图](https://slow.test/photo.svg)\n\n![坏图](https://broken.test/missing.png)',
                  imageIds: [],
                  createdAt: 2,
                },
              ],
            },
          ],
        }),
      )
    })
    await page.goto(url)
    const frames = page.locator('.message.assistant .markdown-image-frame')
    await expect(frames).toHaveCount(2)

    // 未加载完成时显示有尺寸的骨架占位，刷新按钮不可见也不可点击。
    const loading = await frameMetrics(page, 0)
    expect(loading.classes).toContain('is-loading')
    expect(loading.width).toBeGreaterThanOrEqual(200)
    expect(loading.height).toBeGreaterThanOrEqual(120)
    expect(loading.button.disabled).toBe(true)
    expect(loading.button.opacity).toBe(0)
    expect(loading.button.pointerEvents).toBe('none')
    expect(loading.status.display).toBe('flex')
    expect(loading.status.text).toContain('正在获取图片')
    expect(loading.image.opacity).toBe(0)

    // 坏图获取失败且原图也无法显示时给出失败占位，刷新按钮位于占位右上角。
    await expect(frames.nth(1)).toHaveClass(/is-error/)
    await expect
      .poll(async () => (await frameMetrics(page, 1)).button.opacity)
      .toBeGreaterThan(0.5)
    const failed = await frameMetrics(page, 1)
    expect(failed.width).toBeGreaterThanOrEqual(200)
    expect(failed.height).toBeGreaterThanOrEqual(120)
    expect(failed.status.text).toContain('图片加载失败')
    expect(failed.button.disabled).toBe(false)
    expect(failed.button.left).toBeGreaterThanOrEqual(failed.left)
    expect(failed.button.right).toBeLessThanOrEqual(failed.right)
    expect(failed.button.top).toBeGreaterThanOrEqual(failed.top)
    expect(failed.button.top).toBeLessThanOrEqual(failed.top + 12)
    expect(failed.button.right).toBeGreaterThanOrEqual(failed.right - 12)

    // 放行慢图：加载完成后按实际图片尺寸展示，刷新按钮仍贴在右上角。
    releaseSlow()
    await expect(frames.nth(0)).toHaveClass(/is-loaded/)
    await expect
      .poll(async () => (await frameMetrics(page, 0)).image.opacity)
      .toBe(1)
    await expect
      .poll(async () => (await frameMetrics(page, 0)).button.opacity)
      .toBeGreaterThan(0.5)
    const loaded = await frameMetrics(page, 0)
    expect(loaded.width).toBeGreaterThan(300)
    expect(loaded.height).toBeGreaterThan(200)
    expect(loaded.image.opacity).toBe(1)
    expect(loaded.image.naturalWidth).toBe(600)
    expect(loaded.image.src).toMatch(/^blob:/)
    expect(loaded.status.display).toBe('none')
    expect(loaded.button.disabled).toBe(false)
    expect(loaded.button.left).toBeGreaterThanOrEqual(loaded.left)
    expect(loaded.button.right).toBeLessThanOrEqual(loaded.right)
    expect(loaded.button.top).toBeGreaterThanOrEqual(loaded.top)
    expect(loaded.button.top).toBeLessThanOrEqual(loaded.top + 12)
    expect(loaded.button.right).toBeGreaterThanOrEqual(loaded.right - 12)
    expect(await chatImageCount(page)).toBe(1)

    // 失败图恢复后点击刷新即可重新抓取、写入缓存并切换为已加载状态。
    brokenWorks = true
    await frames.nth(1).locator('.markdown-image-refresh').click()
    await expect(frames.nth(1)).toHaveClass(/is-loaded/)
    await expect(frames.nth(1).locator('img')).toHaveAttribute('src', /^blob:/)
    expect(await chatImageCount(page)).toBe(2)
  })
}
