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

async function chooseTemplate(page: Page, version: string, label: string) {
  const trigger =
    version === 'HTML'
      ? page
          .locator('#imagePromptTemplateSelect')
          .locator('..')
          .locator('.custom-select-trigger')
      : page.locator('#imagePromptTemplateSelect-custom-trigger')
  await trigger.click()
  await page
    .locator('#imagePromptTemplateSelect-custom-menu')
    .locator('.custom-select-option')
    .filter({ hasText: label })
    .click()
}

async function seedImageRecords(
  page: Page,
  records: Record<string, unknown>[],
) {
  await page.evaluate(async (items) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('orbit-chat-images-v1')
      request.onupgradeneeded = () =>
        request.result.createObjectStore('generations', { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('generations', 'readwrite')
      const store = tx.objectStore('generations')
      store.clear()
      for (const record of items) store.put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, records)
}

async function seedImageWorkspace(
  page: Page,
  url: string,
  state: Record<string, unknown>,
  records: Record<string, unknown>[],
) {
  await page.goto(url)
  await page.evaluate((value) => {
    localStorage.setItem('orbit-chat-state-v1', JSON.stringify(value))
  }, state)
  await seedImageRecords(page, records)
  await page.reload()
  await page.locator('[data-view="image"]').click()
  await expect(page.locator('#imagePrompt')).toBeVisible()
}

const svgImage = (color: string) =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`,
  )

const taskConfig = {
  provider: 'openai',
  mediaType: 'image',
  count: 1,
  countMode: 'parameter',
  model: 'test-model',
}

function generationRecords() {
  return [
    {
      id: 'task-1',
      type: 'generation-task',
      title: '记录任务',
      detail: '已完成',
      prompt: '记录里的关键词',
      status: 'success',
      startedAt: 1,
      finishedAt: 2,
      requestPhases: [],
      responses: [],
      referenceImageIds: ['ref-1'],
      referenceRoles: {},
      config: taskConfig,
    },
    {
      id: 'batch-1',
      batchId: 'batch-1',
      type: 'generation-batch',
      taskId: 'task-1',
      prompt: '记录里的关键词',
      config: taskConfig,
      imageIds: ['img-1'],
      referenceImageIds: ['ref-1'],
      referenceRoles: {},
      imageCount: 1,
      startedAt: 1,
      createdAt: 2,
      completedAt: 2,
      durationMs: 1,
    },
    {
      id: 'img-1',
      type: 'image',
      src: svgImage('teal'),
      createdAt: 2,
      batchId: 'batch-1',
      prompt: '记录里的关键词',
    },
    {
      id: 'ref-1',
      type: 'image',
      src: svgImage('tomato'),
      createdAt: 1,
    },
    {
      id: 'effect-1',
      type: 'image',
      src: svgImage('steelblue'),
      createdAt: 3,
    },
  ]
}

function failedTaskRecords() {
  return [
    {
      id: 'failed-task',
      type: 'generation-task',
      title: '旧失败任务',
      detail: '请求失败',
      prompt: '旧失败任务',
      status: 'error',
      startedAt: 10,
      finishedAt: 20,
      requestPhases: [],
      responses: [],
      referenceImageIds: [],
      referenceRoles: {},
      config: taskConfig,
      error: { message: '请求失败', occurredAt: 20 },
    },
  ]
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
  test(`${version} 生图右键复制选中的原图，单图可从卡片复制`, async ({
    page,
  }) => {
    const [task, batch, image] = generationRecords()
    const sources = await page.evaluate(() =>
      [640, 960].map((width) => {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = 480
        return canvas.toDataURL()
      }),
    )
    await seedImageWorkspace(page, url, { settings: { demoMode: true } }, [
      task,
      { ...batch, imageIds: ['img-1', 'img-2'], imageCount: 2 },
      { ...image, src: sources[0] },
      { ...image, id: 'img-2', src: sources[1] },
    ])
    const copied: number[] = []
    await page.exposeFunction('recordWidth', (width: number) =>
      copied.push(width),
    )
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'write', {
        async value([item]: ClipboardItem[]) {
          const bitmap = await createImageBitmap(
            await item.getType('image/png'),
          )
          await (
            window as Window & { recordWidth: (width: number) => Promise<void> }
          ).recordWidth(bitmap.width)
          bitmap.close()
        },
      })
    })
    const menu = page.locator('.image-context-menu')
    const copy = menu.getByRole('menuitem', { name: '复制原图' })
    await page
      .locator('.group-card .history-item-info')
      .click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(copy).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.locator('.group-card img[data-image-id="img-2"]').click({
      button: 'right',
      position: { x: 12, y: 40 },
    })
    await expect(copy).toBeVisible()
    await copy.click()
    await expect.poll(() => copied).toEqual([960])
    await expect(menu).toBeHidden()
    await page.locator('[data-history-view="single"]').click()
    const card = page
      .locator('.single-card')
      .filter({ has: page.locator('[data-image-id="img-1"]') })
    await card.locator('.history-item-info').click({ button: 'right' })
    await expect(menu.getByText('下载原图')).toBeVisible()
    await copy.click()
    await expect.poll(() => copied).toEqual([960, 640])
  })

  test(`${version} 视频和失败任务没有复制原图操作`, async ({ page }) => {
    const [task, batch, image] = generationRecords()
    const config = { ...taskConfig, mediaType: 'video' }
    await seedImageWorkspace(page, url, { settings: { demoMode: true } }, [
      { ...task, config },
      { ...batch, config },
      image,
      ...failedTaskRecords(),
    ])
    const menu = page.locator('.image-context-menu')
    for (const selector of ['.history-item', '.generation-task-card.error']) {
      await page.locator(selector).first().click({ button: 'right' })
      await expect(menu).toBeVisible()
      await expect(menu.getByText('复制原图')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
    }
  })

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

  test(`${version} 性能监控开关控制首字、tok/s 与耗时显示`, async ({ page }) => {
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
    await expect(metrics).toContainText('耗时')
    await expect(metrics).toHaveAttribute('title', /输出约 5 tokens/)

    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    const toggle = page
      .locator('label.toggle-row')
      .filter({ hasText: '性能监控' })
    await expect(toggle.locator('input')).toBeChecked()
    await toggle.click()
    await page.locator('#saveSettings').click()
    await expect(metrics).toHaveCount(0)
  })

  test(`${version} 模板库在选前显示效果图与参考图`, async ({ page }) => {
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-preview',
              name: '预览模板',
              prompt: '预览用的关键词',
              referenceImageIds: ['ref-1'],
              previewImageIds: ['effect-1'],
              model: 'gpt-image-1',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('#openImageTemplateLibrary').click()
    const library = page.locator('#imageTemplateLibraryBackdrop')
    await expect(library).toBeVisible()
    const card = library.locator(
      '.template-library-card[data-template-id="template-preview"]',
    )
    await expect(card).toContainText('预览模板')
    await expect(card).toContainText('预览用的关键词')
    await expect(card).toContainText('1 张参考图')
    await expect(card).toContainText('gpt-image-1')
    await expect(card.locator('.template-library-shot')).toHaveCount(1)
    await expect(card.locator('.template-library-ref')).toHaveCount(1)
    await card.locator('.template-library-ref').first().click()
    await expect(page.locator('#chatImageViewer')).toBeVisible()
    await page.keyboard.press('Escape')
    await card.locator('.template-library-shot-open').click()
    await expect(
      version === 'HTML'
        ? page.locator('#imageLightbox')
        : page.locator('#chatImageViewer'),
    ).toBeVisible()
  })

  test(`${version} 模板库长提示词在卡片内滚动并显示滚动条`, async ({ page }) => {
    const longPrompt = '关键词描述'.repeat(120)
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-long',
              name: '长提示词模板',
              prompt: longPrompt,
              referenceImageIds: [],
              previewImageIds: [],
              createdAt: 1,
              updatedAt: 1,
            },
            {
              id: 'template-short',
              name: '短模板',
              prompt: '短提示词',
              referenceImageIds: [],
              previewImageIds: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('#openImageTemplateLibrary').click()
    const card = page.locator(
      '.template-library-card[data-template-id="template-long"]',
    )
    const prompt = card.locator('.template-library-prompt')
    const thumb = card.locator('.prompt-scroll-thumb')
    await expect(thumb).toBeVisible()
    const metrics = await card.evaluate((el) => {
      const text = el.querySelector('.template-library-prompt') as HTMLElement
      const bar = el.querySelector('.prompt-scroll-thumb') as HTMLElement
      const actions = el.querySelector('.template-library-actions') as HTMLElement
      return {
        card: el.getBoundingClientRect().height,
        prompt: text.getBoundingClientRect().height,
        promptScroll: text.scrollHeight,
        thumb: bar.getBoundingClientRect().height,
        thumbTop: bar.getBoundingClientRect().top,
        promptTop: text.getBoundingClientRect().top,
        promptBottom: text.getBoundingClientRect().bottom,
        actionsTop: actions.getBoundingClientRect().top,
      }
    })
    expect(metrics.card).toBeLessThan(420)
    expect(metrics.prompt).toBeGreaterThan(90)
    expect(metrics.prompt).toBeLessThan(130)
    expect(metrics.promptScroll).toBeGreaterThan(metrics.prompt + 40)
    expect(metrics.thumb).toBeGreaterThan(20)
    expect(metrics.thumb).toBeLessThan(metrics.prompt - 20)
    expect(metrics.thumbTop).toBeGreaterThanOrEqual(metrics.promptTop - 1)
    expect(metrics.actionsTop).toBeGreaterThanOrEqual(
      metrics.promptBottom - 1,
    )
    const shortCardHeight = await page
      .locator('.template-library-card[data-template-id="template-short"]')
      .evaluate((el) => el.getBoundingClientRect().height)
    expect(Math.abs(shortCardHeight - metrics.card)).toBeLessThan(1)

    const moved = await prompt.evaluate((el) => {
      el.scrollTop = 240
      return el.scrollTop
    })
    expect(moved).toBeGreaterThan(100)
    await expect
      .poll(() =>
        card.evaluate((el) => {
          const text = el.querySelector('.template-library-prompt') as HTMLElement
          const bar = el.querySelector('.prompt-scroll-thumb') as HTMLElement
          return Math.round(bar.getBoundingClientRect().top - text.getBoundingClientRect().top)
        }),
      )
      .toBeGreaterThan(10)

    await expect(
      page
        .locator('.template-library-card[data-template-id="template-short"]')
        .locator('.prompt-scroll-thumb'),
    ).toBeHidden()
  })

  test(`${version} 模板库可上传、删除效果图并使用模板`, async ({ page }) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-manage',
              name: '管理模板',
              prompt: '管理模板关键词',
              referenceImageIds: [],
              previewImageIds: ['effect-1'],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('#openImageTemplateLibrary').click()
    const card = page.locator(
      '.template-library-card[data-template-id="template-manage"]',
    )
    await card.locator('input[type="file"]').setInputFiles({
      name: 'effect.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png.split(',')[1], 'base64'),
    })
    await expect(card.locator('.template-library-shot')).toHaveCount(2)
    await card
      .locator('.template-library-shot')
      .first()
      .locator('.template-library-shot-remove')
      .click()
    await expect(card.locator('.template-library-shot')).toHaveCount(1)
    await card.locator('[data-template-action="use"]').click()
    await expect(page.locator('#imageTemplateLibraryBackdrop')).toBeHidden()
    await expect(page.locator('#imagePrompt')).toHaveValue('管理模板关键词')
  })

  test(`${version} 模板库支持搜索名称与关键词`, async ({ page }) => {
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-sea',
              name: '海洋风光',
              prompt: 'ocean waves at sunset',
              referenceImageIds: [],
              previewImageIds: [],
              createdAt: 1,
              updatedAt: 1,
            },
            {
              id: 'template-city',
              name: '城市夜景',
              prompt: 'city lights long exposure',
              referenceImageIds: [],
              previewImageIds: [],
              createdAt: 2,
              updatedAt: 2,
            },
            {
              id: 'template-portrait',
              name: '人物肖像',
              prompt: 'studio portrait soft light',
              referenceImageIds: [],
              previewImageIds: [],
              createdAt: 3,
              updatedAt: 3,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('#openImageTemplateLibrary').click()
    const cards = page.locator('.template-library-card')
    await expect(cards).toHaveCount(3)
    const search = page.locator('#templateLibrarySearch')
    await search.fill('夜景')
    await expect(cards).toHaveCount(1)
    await expect(
      page.locator('.template-library-card[data-template-id="template-city"]'),
    ).toBeVisible()
    await search.fill('LIGHTS')
    await expect(cards).toHaveCount(1)
    await expect(
      page.locator('.template-library-card[data-template-id="template-city"]'),
    ).toBeVisible()
    await search.fill('不存在的模板')
    await expect(cards).toHaveCount(0)
    await expect(page.locator('#templateLibraryBody')).toContainText('没有匹配')
    await search.fill('')
    await expect(cards).toHaveCount(3)
  })

  test(`${version} 模板库可编辑名称、关键词与参考图`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'Worker', { value: undefined, configurable: true })
    })
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-edit',
              name: '待编辑模板',
              prompt: '旧关键词',
              referenceImageIds: ['ref-1'],
              previewImageIds: ['effect-1'],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('#openImageTemplateLibrary').click()
    const card = page.locator(
      '.template-library-card[data-template-id="template-edit"]',
    )
    await card.locator('[data-template-action="edit"]').click()
    const editor = page.locator('#imageTemplateEditorBackdrop')
    await expect(editor).toBeVisible()
    await expect(page.locator('#templateEditorName')).toHaveValue('待编辑模板')
    await expect(page.locator('#templateEditorPrompt')).toHaveValue('旧关键词')
    await expect(
      page.locator('[data-template-editor-reference-id="ref-1"]'),
    ).toBeVisible()
    await page.locator('#templateEditorName').fill('改过的模板')
    await page.locator('#templateEditorPrompt').fill('新的关键词')
    await page
      .locator('[data-template-editor-remove="reference"]')
      .click()
    await expect(
      page.locator('[data-template-editor-reference-id="ref-1"]'),
    ).toHaveCount(0)
    await page.locator('#saveTemplateEditor').click()
    await expect(editor).toBeHidden()
    await expect(card).toContainText('改过的模板')
    await expect(card).toContainText('新的关键词')
    await expect(card).toContainText('纯提示词')
    await expect(card.locator('.template-library-ref')).toHaveCount(0)
    const saved = await page.evaluate(() => {
      const state = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      return (state.settings?.imagePromptTemplates || []).find(
        (item: { id: string }) => item.id === 'template-edit',
      )
    })
    expect(saved.name).toBe('改过的模板')
    expect(saved.prompt).toBe('新的关键词')
    expect(saved.referenceImageIds).toEqual([])

    await card.locator('[data-template-action="edit"]').click()
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function (file) {
        setTimeout(() => read.call(this, file), 700)
      }
    })
    await editor.locator('[data-template-editor-upload="reference"]').setInputFiles({
      name: 'reference.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(decodeURIComponent(svgImage('purple').split(',')[1])),
    })
    await expect(editor.locator('#saveTemplateEditor')).toBeDisabled()
    await expect(editor.locator('#cancelTemplateEditor')).toBeDisabled()
    await expect(editor.locator('[data-template-editor-reference-id]')).toHaveCount(1)
    await editor.locator('#saveTemplateEditor').click()
    await expect(editor).toBeHidden()
    await expect(card.locator('.template-library-ref')).toHaveCount(1)
  })

  test(`${version} 生成记录可保存为带参考图的关键词模板`, async ({
    page,
  }) => {
    await seedImageWorkspace(
      page,
      url,
      { settings: { demoMode: true }, ...conversations },
      generationRecords(),
    )
    page.on('dialog', async (dialog) => {
      if (dialog.type() === 'prompt') await dialog.accept('记录模板')
      else await dialog.accept()
    })
    await page.locator('.history-image-button').first().click()
    await page.locator('#lightboxSaveTemplate').click()
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = JSON.parse(
            localStorage.getItem('orbit-chat-state-v1') || '{}',
          )
          return (state.settings?.imagePromptTemplates || []).some(
            (template: { name?: string }) => template.name === '记录模板',
          )
        }),
      )
      .toBe(true)
    const template = await page.evaluate(() => {
      const state = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      return (state.settings?.imagePromptTemplates || []).find(
        (item: { name?: string }) => item.name === '记录模板',
      )
    })
    expect(template.prompt).toBe('记录里的关键词')
    expect(template.referenceImageIds).toEqual(['ref-1'])
    expect(template.previewImageIds).toEqual(['img-1'])
    expect(template.model).toBe('test-model')
  })

  test(`${version} 选择带参考图的模板直接追加不覆盖`, async ({ page }) => {
    const dialogs: string[] = []
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message())
      await dialog.accept()
    })
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: true,
          imagePromptTemplates: [
            {
              id: 'template-append',
              name: '追加模板',
              prompt: '模板关键词',
              referenceImageIds: ['ref-1'],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          activeImagePromptTemplateId: '',
        },
        ...conversations,
      },
      generationRecords(),
    )
    await page.locator('[data-history-action="edit"]').first().click()
    await expect(page.locator('#imageReferenceCount')).toHaveText('1 张参考图')
    await chooseTemplate(page, version, '追加模板')
    await expect(page.locator('#imagePrompt')).toHaveValue('模板关键词')
    await expect(page.locator('#imageReferenceCount')).toHaveText('2 张参考图')
    expect(dialogs.filter((message) => message.includes('覆盖'))).toEqual([])
  })

  test(`${version} 重试失败记录时新卡片出现即隐藏旧卡片`, async ({
    page,
  }) => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await page.route('**/images/generations', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ url: png }] }),
      })
    })
    await seedImageWorkspace(
      page,
      url,
      {
        settings: {
          demoMode: false,
          imageBaseUrl: 'https://retry.test/v1',
          imageApiKey: 'test-key',
          imageModel: 'test-model',
          imageProvider: 'openai',
          deleteRetriedRecordOnSuccess: true,
        },
        ...conversations,
      },
      failedTaskRecords(),
    )
    await page.evaluate(() => {
      const list = document.querySelector('#imageHistory')!
      const snapshots: boolean[] = []
      ;(
        window as unknown as { __retrySnapshots: boolean[] }
      ).__retrySnapshots = snapshots
      const observer = new MutationObserver(() => {
        if (!list.querySelector('.generation-task-card.running')) return
        snapshots.push(
          Array.from(list.querySelectorAll('.generation-task-card')).some(
            (card) =>
              !card.classList.contains('running') &&
              (card.textContent || '').includes('旧失败任务'),
          ),
        )
      })
      observer.observe(list, { childList: true, subtree: true })
    })
    await page
      .locator('.generation-task-card')
      .filter({ hasText: '旧失败任务' })
      .locator('[data-generation-action="retry-task"]')
      .click()
    await expect(page.locator('.history-item')).toHaveCount(1, {
      timeout: 8000,
    })
    const snapshots = await page.evaluate(
      () =>
        (
          window as unknown as { __retrySnapshots: boolean[] }
        ).__retrySnapshots,
    )
    expect(snapshots.length).toBeGreaterThan(0)
    expect(snapshots).not.toContain(true)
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
    await page.locator('[data-view="image"]').click()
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
