import { test, expect, type Page } from '@playwright/test'

const versions = [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
] as const

async function seed(page: Page, url: string, state: Record<string, unknown>) {
  await page.goto(url)
  await page.evaluate((value) => {
    localStorage.setItem('orbit-chat-state-v1', JSON.stringify(value))
  }, state)
  await page.reload()
  await page.locator('[data-view="chat"]').click()
  await expect(page.locator('#messageInput')).toBeVisible()
}

async function openImageSettings(page: Page) {
  await page.locator('#topbarSettings').click()
  await page.locator('#settings-tab-image').click()
}

async function chooseProfile(
  page: Page,
  version: string,
  label: string,
) {
  const trigger =
    version === 'HTML'
      ? page
          .locator('#imageProfileSelect')
          .locator('..')
          .locator('.custom-select-trigger')
      : page.locator('#imageProfileSelect-custom-trigger')
  await trigger.click()
  await page
    .locator('#imageProfileSelect-custom-menu')
    .locator('.custom-select-option')
    .filter({ hasText: label })
    .click()
}

const conversations = {
  activeConversationId: 'a',
  conversations: ['a', 'b'].map((id, index) => ({
    id,
    title: `会话${id.toUpperCase()}`,
    createdAt: 3 - index,
    messages: [
      {
        id: `m-${id}`,
        role: 'user',
        content: `问题${id}`,
        imageIds: [],
        createdAt: 1,
      },
    ],
  })),
}

for (const [version, url] of versions) {
  test(`${version} 归档对话从最近对话移出并可取消归档`, async ({ page }) => {
    await seed(page, url, {
      settings: { demoMode: true, chatStream: true },
      ...conversations,
    })
    const rowA = page
      .locator('.conversation-row')
      .filter({ hasText: '会话A' })
    await rowA.hover()
    await rowA.locator('.conversation-more').click()
    await page.getByRole('menuitem', { name: '归档对话' }).click()
    await expect(
      page.locator('.conversation-row').filter({ hasText: '会话A' }),
    ).toHaveCount(0)
    await expect(page.locator('#conversationCount')).toHaveText('1')
    const toggle = page.locator('.conversation-archive-toggle')
    await expect(toggle).toContainText('已归档')
    await toggle.click()
    const archived = page
      .locator('.conversation-row.archived')
      .filter({ hasText: '会话A' })
    await expect(archived).toBeVisible()
    await archived.hover()
    await archived.locator('.conversation-more').click()
    await page.getByRole('menuitem', { name: '取消归档' }).click()
    await expect(page.locator('.conversation-archive-toggle')).toHaveCount(0)
    await expect(
      page.locator('.conversation-row').filter({ hasText: '会话A' }),
    ).toHaveCount(1)
  })

  test(`${version} 生成速度开关控制首字与 tok/s 显示`, async ({ page }) => {
    const api = 'https://metrics.test/v1'
    let requests = 0
    await page.route(`${api}/chat/completions`, async (route) => {
      requests += 1
      await route.fulfill({
        json: {
          choices: [{ message: { content: '这是五个词的回答' } }],
          usage: { completion_tokens: 5, total_tokens: 9 },
        },
      })
    })
    const settings = {
      demoMode: false,
      chatStream: false,
      chatBaseUrl: api,
      chatApiKey: 'test-key',
      chatModel: 'metrics-model',
      showChatMetrics: true,
    }
    await seed(page, url, { settings, ...conversations })
    await page.locator('#messageInput').fill('测速')
    await page.locator('#sendButton').click()
    await expect.poll(() => requests).toBe(1)
    const metrics = page.locator('.message.assistant .message-metrics')
    await expect(metrics).toContainText('首字')
    await expect(metrics).toContainText('tok/s')
    await expect(metrics).toHaveAttribute('title', /输出约 5 tokens/)

    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    const toggle = page
      .locator('label.toggle-row')
      .filter({ hasText: '显示生成速度' })
    await expect(toggle.locator('input')).toBeChecked()
    await toggle.click()
    await page.locator('#saveSettings').click()
    await expect(metrics).toHaveCount(0)
  })

  test(`${version} 切换接口模板同时恢复保存的协议`, async ({ page }) => {
    const profile = (id: string, name: string, imageProvider: string) => ({
      id,
      name,
      baseUrl: `https://${id}.test/v1`,
      apiKey: 'test-key',
      model: `${id}-model`,
      models: [`${id}-model`],
      imageProvider,
      countMode: 'parameter',
      backgroundMode: 'parameter',
      createdAt: 1,
      updatedAt: 1,
    })
    await seed(page, url, {
      settings: {
        demoMode: true,
        imageBaseUrl: 'https://openai.test/v1',
        imageApiKey: 'test-key',
        imageModel: 'openai-model',
        imageProvider: 'openai',
      },
      connectionProfiles: {
        image: [
          profile('openai', 'OpenAI 模板', 'openai'),
          profile('xai', 'xAI 模板', 'xai'),
        ],
      },
      activeConnectionProfiles: { image: 'openai' },
      ...conversations,
    })
    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-image').click()
    await chooseProfile(page, version, 'xAI 模板')
    if (version === 'HTML') {
      await expect(page.locator('#imageProvider')).toHaveValue('xai')
    } else {
      await expect(page.locator('#imageProvider-custom-trigger')).toContainText(
        'xAI / Grok',
      )
    }
    await chooseProfile(page, version, 'OpenAI 模板')
    if (version === 'HTML') {
      await expect(page.locator('#imageProvider')).toHaveValue('openai')
    } else {
      await expect(page.locator('#imageProvider-custom-trigger')).toContainText(
        'OpenAI 兼容',
      )
    }
  })

  test(`${version} 复制视频任务恢复协议模型与视频参数`, async ({ page }) => {
    await page.goto(url)
    await page.evaluate(
      (value) => localStorage.setItem('orbit-chat-state-v1', JSON.stringify(value)),
      {
        settings: {
          demoMode: true,
          imageProvider: 'openai',
          imageModel: 'image-model',
          imageOptions: { mediaType: 'image', videoDuration: 8, provider: 'openai', model: 'image-model' },
        },
        ...conversations,
      },
    )
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('orbit-chat-images-v1')
        request.onupgradeneeded = () =>
          request.result.createObjectStore('generations', { keyPath: 'id' })
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('generations', 'readwrite')
        tx.objectStore('generations').put({
          id: 'video-task',
          type: 'generation-task',
          title: '视频任务',
          detail: '已生成 1 个视频',
          prompt: '视频任务提示词',
          status: 'success',
          startedAt: 1,
          finishedAt: 2,
          requestPhases: [],
          responses: [],
          referenceImageIds: [],
          config: {
            mediaType: 'video',
            provider: 'xai',
            model: 'grok-video',
            videoDuration: 6,
            videoResolution: '1080p',
            videoAudio: false,
            sizeMode: 'ratio',
            resolution: '1K',
            ratio: '16:9',
            width: 1824,
            height: 1024,
            quality: 'auto',
            reasoningEffort: 'auto',
            format: 'png',
            compression: 0,
            background: 'auto',
            moderation: 'auto',
            count: 1,
            countMode: 'parameter',
            backgroundMode: 'parameter',
            compressReferences: true,
            referenceCompressionLimitMb: 1,
          },
        })
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      db.close()
    })
    await page.reload()
    const card = page
      .locator('.generation-task-card')
      .filter({ hasText: '视频任务提示词' })
    await expect(card).toBeVisible()
    await card.locator('[data-generation-action="reuse-task"]').click()
    await expect(page.locator('#imageModelQuick')).toHaveValue('grok-video')
    await expect(page.locator('#imageProviderQuick')).toHaveValue('xai')
    await expect(page.locator('#mediaType')).toHaveValue('video')
    await expect(page.locator('#videoDuration')).toHaveValue('6')
    await expect(page.locator('#videoResolution')).toHaveValue('1080p')
    await expect(page.locator('#videoAudio')).toHaveValue('off')
  })
}
