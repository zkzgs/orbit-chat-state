import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readBackup } from './helpers/backup'
import { chooseDataScope } from './helpers/data-scope'

const versions = [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]
const scopes = [
  'chat',
  'image',
  'config',
  'workspace',
  'chat-config',
  'image-config',
  'all',
]
const keys = (scope: string) =>
  scope === 'all'
    ? ['chat', 'image', 'config']
    : scope === 'workspace'
      ? ['chat', 'image']
      : scope.split('-')
async function records(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('orbit-chat-images-v1')
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const result = await new Promise<any[]>((resolve, reject) => {
      const r = db
        .transaction('generations')
        .objectStore('generations')
        .getAll()
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    db.close()
    return result
  })
}
async function state(page: Page) {
  return page.evaluate(() =>
    JSON.parse(localStorage.getItem('orbit-chat-state-v1')!),
  )
}
async function seed(page: Page, url: string) {
  await page.goto(url)
  await page.evaluate(async () => {
    const profile = (kind: string, id: string, name: string) => ({
      id,
      name,
      baseUrl: 'https://old.example/v1',
      apiKey: 'test-old',
      model: `${kind}-old`,
      models: [`${kind}-old`, `${kind}-extra`],
      createdAt: 1,
      updatedAt: 1,
    })
    localStorage.setItem(
      'orbit-chat-state-v1',
      JSON.stringify({
        settings: {
          demoMode: false,
          chatBaseUrl: 'https://old.example/v1',
          chatApiKey: 'test-old',
          chatModel: 'chat-old',
          imageBaseUrl: 'https://old.example/v1',
          imageApiKey: 'test-old',
          imageModel: 'image-old',
          imagePromptTemplates: [
            {
              id: 'prompt',
              name: '站点/提示/旧模板',
              prompt: 'old',
              referenceImageIds: ['t'],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
        connectionProfiles: {
          chat: [
            profile('chat', 'old', '站点/分组/旧模板'),
            {
              ...profile('chat', 'new', '站点/其他/新模板'),
              model: 'chat-new',
              apiKey: 'test-new',
              models: ['chat-new'],
            },
            profile('chat', 'plain', '普通模板'),
          ],
          image: [profile('image', 'image', '站点/生图/模板')],
        },
        activeConnectionProfiles: { chat: 'old', image: 'image' },
        conversations: [
          {
            id: 'chat',
            title: 'keep chat',
            createdAt: 1,
            messages: [
              {
                id: 'msg',
                role: 'user',
                content: 'old message',
                imageIds: ['x', 'a'],
                createdAt: 1,
              },
            ],
          },
        ],
        activeConversationId: 'chat',
        contextMode: 'client',
      }),
    )
    localStorage.setItem(
      'orbit-image-favorite-folders-v1',
      JSON.stringify([
        { id: 'c', name: '目标收藏夹', isDefault: true },
        { id: 'other', name: '其他收藏夹' },
      ]),
    )
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('orbit-chat-images-v1')
      r.onupgradeneeded = () =>
        r.result.createObjectStore('generations', { keyPath: 'id' })
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('generations', 'readwrite'),
        store = tx.objectStore('generations')
      store.clear()
      for (const id of ['x', 'a', 'b', 'z', 't'])
        store.put({
          id,
          type: 'image',
          src:
            'data:image/svg+xml,' +
            encodeURIComponent(
              `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text>${id}</text></svg>`,
            ),
          createdAt: 1,
          favoriteFolderIds:
            id === 'a'
              ? ['c', 'other']
              : ['b', 'z'].includes(id)
                ? ['other']
                : [],
        })
      for (const id of ['a', 'b'])
        store.put({
          id: `batch-${id}`,
          batchId: `batch-${id}`,
          type: 'generation-batch',
          imageIds: [id],
          referenceImageIds: [],
          imageCount: 1,
          prompt: id,
          config: { model: 'image-old', count: 1 },
          createdAt: 1,
          startedAt: 1,
        })
      store.put({
        id: 'failed',
        type: 'generation-task',
        status: 'error',
        prompt: 'failed task',
        config: { model: 'image-old', count: 1 },
        referenceImageIds: [],
        favoriteFolderIds: ['other'],
        startedAt: 1,
        finishedAt: 2,
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload()
  await expect(page.locator('#imageHistory .history-select')).toHaveCount(3)
}
async function settings(page: Page, tab: string) {
  await page.locator('#topbarSettings').click()
  await page.locator(`#settings-tab-${tab}`).click()
}
async function template(page: Page, id: string, value: string) {
  await page.locator(`#${id}`).selectOption(value, { force: true })
}

for (const [version, url] of versions) {
  test(`${version}: clear scope keeps three options on one row`, async ({ page }) => {
    await seed(page, url)
    await settings(page, 'data')
    await page.locator('#resetLocalData').click()
    const options = page.locator('#dataScopeBackdrop .data-scope-option')
    await expect(options).toHaveText(['对话', '生图', '配置'])
    for (const width of [576, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect.poll(() => options.evaluateAll((items, width) => {
        const boxes = items.map(item => item.getBoundingClientRect())
        return innerWidth === width && boxes.length === 3 && boxes.every(box =>
          box.width > 0 && box.y === boxes[0].y && box.left >= 0 && box.right <= width,
        )
      }, width)).toBe(true)
    }
  })
  test(`${version}: API edits clear old models; templates preserve model and list`, async ({
    page,
  }) => {
    await page.route('https://old.example/**', (route) => {
      return route.fulfill({ json: { data: [{ id: 'fetched' }] } })
    })
    await seed(page, url)
    await settings(page, 'chat')
    for (const kind of ['chat', 'image']) {
      await page.locator(`#settings-tab-${kind}`).click()
      for (const field of ['BaseUrl', 'ApiKey']) {
        await template(
          page,
          `${kind}ProfileSelect`,
          kind === 'chat' ? 'old' : 'image',
        )
        const input = page.locator(`#${kind}${field}`),
          original = await input.inputValue()
        await input.fill(original)
        await expect(page.locator(`#${kind}Model`)).toHaveValue(`${kind}-old`)
        await input.fill(original + 'changed')
        await expect(page.locator(`#${kind}ProfileSelect`)).toHaveValue(
          kind === 'chat' ? 'old' : 'image',
        )
        await expect(page.locator(`#${kind}Model`)).toHaveValue('')
        await page.locator(`#${kind}Model`).focus()
        await expect(
          page
            .locator('.model-dropdown:visible .model-option')
            .filter({ hasText: `${kind}-old` }),
        ).toHaveCount(0)
        await page.locator('#settingsTitle').click()
      }
    }
    const overwrite = async (dialog: import('@playwright/test').Dialog) => {
      await dialog.accept(
        dialog.type() === 'prompt' ? '站点/生图/模板' : undefined,
      )
    }
    page.on('dialog', overwrite)
    await page.locator('#imageModel').fill('image-replacement')
    await page.locator('#saveImageProfile').click()
    page.off('dialog', overwrite)
    await page.locator('#imageModel').focus()
    await expect(page.locator('.model-dropdown:visible')).not.toContainText(
      'image-old',
    )
    await page.locator('#settingsTitle').click()
    await page.locator('#settings-tab-chat').click()
    await template(page, 'chatProfileSelect', 'new')
    await expect(page.locator('#chatModel')).toHaveValue('chat-new')
    await page.getByRole('button', { name: '选择模型' }).click()
    await expect(page.getByRole('checkbox', { name: 'chat-new' })).toBeVisible()
    await page.locator('#settingsTitle').click()
    await page.locator('#saveSettings').click()
    await page.reload()
    await settings(page, 'chat')
    await expect(page.locator('#chatModel')).toHaveValue('chat-new')
  })
  test(`${version}: late model-list response cannot restore a changed connection cache`, async ({
    page,
  }) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('https://old.example/v1/models', async (route) => {
      if (route.request().headers().authorization === 'Bearer changed-key') {
        await route.fulfill({ json: { data: [{ id: 'replacement-model' }] } })
        return
      }
      await gate
      await route.fulfill({ json: { data: [{ id: 'stale-model' }] } })
    })
    await seed(page, url)
    await settings(page, 'chat')
    await page.getByRole('button', { name: '选择模型' }).click()
    const request = page.waitForRequest('https://old.example/v1/models')
    await page.getByRole('button', { name: '获取模型' }).click()
    await request
    await page.locator('#chatApiKey').fill('changed-key')
    release()
    await expect(page.getByRole('checkbox', { name: 'stale-model' })).toHaveCount(0)
    await expect(page.locator('#chatModel')).toHaveValue('')
    await page.locator('#chatModel').focus()
    await expect(page.locator('.model-dropdown:visible')).toContainText('replacement-model')
    await expect(page.locator('.model-dropdown:visible')).not.toContainText(
      'stale-model',
    )
    await page.locator('#settingsTitle').click()
    await page.locator('#saveSettings').click()
    await page.reload()
    await settings(page, 'chat')
    await expect(page.locator('#chatModel')).toHaveValue('')
  })
  test(`${version}: grouped templates support typed filtering and plain names`, async ({
    page,
  }, testInfo) => {
    await seed(page, url)
    await settings(page, 'chat')
    const host = page.locator('#chatProfileSelect').locator('..'),
      search = host.getByRole('searchbox')
    await host.locator('.custom-select-trigger').click()
    await expect(host.locator('.template-group-label')).toContainText([
      '站点 / 分组',
      '站点 / 其他',
    ])
    const group = host.getByRole('button', { name: '站点 / 其他' })
    const otherGroup = host.getByRole('button', { name: '站点 / 分组' })
    for (const theme of ['light', 'dark']) {
      await page.locator('html').evaluate((el, theme) => el.setAttribute('data-theme', theme), theme)
      expect(await group.evaluate((el) => getComputedStyle(el).borderInlineStartColor)).not.toBe(
        await otherGroup.evaluate((el) => getComputedStyle(el).borderInlineStartColor),
      )
      await expect(group).toHaveCSS('font-size', '13px')
    }
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    await expect(host.getByRole('button', { name: '新模板', exact: true })).toHaveCount(0)
    await group.press('Enter')
    await expect(group).toHaveAttribute('aria-expanded', 'true')
    await expect(host.getByRole('button', { name: '新模板', exact: true })).toBeVisible()
    await group.press('Enter')
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    await search.pressSequentially('新模板')
    await expect(host.locator('.custom-select-option')).toHaveCount(1)
    await host.getByRole('button', { name: '新模板', exact: true }).click()
    await expect(page.locator('#chatModel')).toHaveValue('chat-new')
    await host.locator('.custom-select-trigger').click()
    await search.fill('普通模板')
    await host.getByRole('button', { name: '普通模板', exact: true }).click()
    await expect(page.locator('#chatModel')).toHaveValue('chat-old')
    await host.locator('.custom-select-trigger').click()
    await search.fill('no match')
    await expect(host.locator('.custom-select-menu')).toContainText(
      '无匹配模板',
    )
    await page.locator('#settingsTitle').click()
    await page.locator('#settings-tab-image').click()
    const imageHost = page.locator('#imageProfileSelect').locator('..')
    await imageHost.locator('.custom-select-trigger').click()
    await imageHost.getByRole('searchbox').fill('生图')
    await expect(imageHost.locator('.custom-select-option')).toHaveCount(1)
    await page.setViewportSize({ width: 420, height: 860 })
    await page.screenshot({
      path: testInfo.outputPath('templates.png'),
    })
  })
  test(`${version}: noncredential model fields keep API secrets masked`, async ({
    page,
  }) => {
    await seed(page, url)
    await settings(page, 'chat')
    await expect(page.locator('#chatModel')).toHaveAttribute('type', 'text')
    await expect(page.locator('#chatModel')).toHaveAttribute(
      'autocomplete',
      'off',
    )
    await expect(page.locator('#chatModel')).toHaveAttribute(
      'name',
      /orbit-.*-model/,
    )
    await expect(page.locator('#chatApiKey')).toHaveAttribute(
      'type',
      'password',
    )
    await expect(page.locator('#chatApiKey')).toHaveAttribute(
      'autocomplete',
      'new-password',
    )
    await page.locator('[data-target="chatApiKey"]').click()
    await expect(page.locator('#chatApiKey')).toHaveAttribute('type', 'text')
  })
  test(`${version}: curated models leave the API catalog intact and stay with their template`, async ({ page }) => {
    const long = 'provider/very-long-model-identifier-for-narrow-viewports-2026'
    await seed(page, url)
    await settings(page, 'chat')
    await page.route('https://old.example/v1/models', (route) => route.fulfill({ json: { data: [{ id: 'upstream-only' }, { id: long }] } }))
    await page.getByRole('button', { name: '选择模型' }).click()
    await page.getByRole('button', { name: '获取模型' }).click()
    const search = page.getByRole('searchbox', { name: '搜索接口模型' })
    await expect(search).toHaveCSS('border-top-left-radius', '5px')
    await expect(search).toHaveCSS('padding-left', '10px')
    await expect(page.getByRole('checkbox', { name: 'upstream-only' })).toBeVisible()
    await page.getByRole('button', { name: '全选', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'upstream-only' })).toBeChecked()
    await expect(page.getByRole('checkbox', { name: long })).toBeChecked()
    await page.getByRole('button', { name: '全不选', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'upstream-only' })).not.toBeChecked()
    await expect(page.getByRole('checkbox', { name: long })).not.toBeChecked()
    await search.fill('very-long')
    await page.getByRole('checkbox', { name: long }).check()
    await page.getByRole('button', { name: '应用' }).click()
    await page.getByRole('button', { name: '手动添加' }).click()
    await page.getByRole('textbox', { name: '模型 ID' }).fill('local-model')
    await page.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('button', { name: '选择模型' }).click()
    await expect(page.getByRole('checkbox', { name: 'upstream-only' })).not.toBeChecked()
    await expect(page.getByRole('checkbox', { name: long })).toBeChecked()
    await page.getByRole('button', { name: '取消', exact: true }).first().click()
    await page.locator('#chatModel').click()
    const menu = page.locator('.model-dropdown:visible')
    await expect(menu.locator('.model-option[data-model-value], button.model-option')).toHaveText(['local-model', long])
    await expect(menu.getByRole('button', { name: '获取模型' })).toHaveCount(0)
    await page.locator('#settingsTitle').click()
    await page.locator('#updateChatProfile').click()
    await page.locator('#saveSettings').click()
    await page.reload()
    await page.setViewportSize({ width: 390, height: 860 })
    await page.locator('[data-view="chat"]').click()
    const quick = page.locator('#chatModelQuick')
    await quick.click()
    const option = menu.getByRole('button', { name: long, exact: true }).or(menu.getByRole('option', { name: long, exact: true }))
    await expect(option).toBeVisible()
    await expect(option).toHaveCSS('white-space', 'normal')
    const box = (await menu.boundingBox())!
    const field = (await quick.boundingBox())!
    expect(box.width).toBeCloseTo(field.width, 0)
    expect(box.x).toBeCloseTo(field.x, 0)
    expect(await option.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await option.click()
    await expect(quick).toHaveValue(long)
    await expect(quick).toHaveAttribute('type', 'text')
    await settings(page, 'chat')
    await template(page, 'chatProfileSelect', 'new')
    await expect(page.getByRole('region', { name: '对话模型列表' }).getByRole('button', { name: /^移除 / })).toHaveCount(0)
    await template(page, 'chatProfileSelect', 'old')
    await expect(page.getByRole('button', { name: `移除 ${long}` })).toBeVisible()
  })
  test(`${version}: image model list falls back to the interface and keeps a compact field`, async ({ page }) => {
    await seed(page, url)
    await settings(page, 'image')
    await page.getByRole('button', { name: '手动添加' }).click()
    await page.getByRole('textbox', { name: '模型 ID' }).fill('preferred-image')
    await page.getByRole('button', { name: '添加', exact: true }).click()
    await page.locator('#saveSettings').click()
    const quick = page.locator('#imageModelQuick')
    const options = page.locator('.model-dropdown:visible button.model-option')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const input = (await quick.boundingBox())!
      const row = (await page.locator('.image-model-quick').boundingBox())!
      const protocol = (await page.locator('.image-model-quick .custom-select-trigger').boundingBox())!
      expect(input.width).toBeCloseTo(protocol.width, 0)
      expect(input.y).toBeCloseTo(protocol.y, 0)
      expect(input.width).toBeGreaterThan(120)
      expect(input.width).toBeLessThan(row.width - 50)
      expect(input.x + input.width).toBeLessThanOrEqual(width)
    }
    await quick.click()
    await expect(options).toHaveText(['preferred-image'])
    const menu = (await page.locator('.model-dropdown:visible').boundingBox())!
    expect(menu.width).toBeCloseTo((await quick.boundingBox())!.width, 0)
    await expect(quick).toHaveCSS('outline-style', 'none')
    await options.click()
    await expect(quick).toHaveValue('preferred-image')
    await settings(page, 'image')
    await page.getByRole('button', { name: '移除 preferred-image' }).click()
    await page.locator('#saveSettings').click()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await quick.click()
    await expect(options).toHaveText(['image-extra', 'image-old'])
    await expect(quick).toHaveValue('preferred-image')
  })
  test(`${version}: model toolbar stays grouped and feedback follows the default model field`, async ({ page }) => {
    await seed(page, url)
    await settings(page, 'chat')
    const section = page.getByRole('region', { name: '对话模型列表' })
    const toggle = section.getByRole('button', { name: '选择模型' })
    const model = page.locator('#chatModel')
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    await page.route('https://old.example/v1/models', async (route) => {
      await pending
      await route.fulfill({ json: { data: [{ id: 'fresh-model' }] } })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await toggle.click()
    const toolbar = section.locator('.model-source-toolbar')
    const buttons = toolbar.getByRole('button')
    const search = toolbar.getByRole('searchbox')
    await expect(buttons).toHaveCount(3)
    const searchBox = (await search.boundingBox())!
    for (const button of await buttons.all()) {
      const box = (await button.boundingBox())!
      expect(box.x).toBeGreaterThan(searchBox.x + searchBox.width - 1)
      expect(Math.abs(box.y - searchBox.y)).toBeLessThan(3)
    }
    await toolbar.getByRole('button', { name: '获取模型' }).click()
    try {
      await toggle.click()
      await expect(toolbar).toBeHidden()
      await model.click()
      await expect(page.locator('.model-dropdown:visible').getByRole('status')).toHaveText('正在获取模型…')
    } finally { finish() }
    await expect(page.locator('.model-dropdown:visible').getByRole('status')).toHaveCount(0)
    await page.route('https://old.example/v1/models', (route) => route.fulfill({ status: 500, json: { error: { message: '测试错误' } } }))
    await toggle.click()
    await page.setViewportSize({ width: 390, height: 900 })
    for (const button of await buttons.all()) {
      const box = (await button.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    await toolbar.getByRole('button', { name: '获取模型' }).click()
    await toggle.click()
    await expect(toolbar).toBeHidden()
  })
  test(`${version}: expanding a scrolled template group keeps scroll position`, async ({ page }) => {
    await seed(page, url)
    await page.evaluate(() => {
      const key = 'orbit-chat-state-v1'
      const data = JSON.parse(localStorage.getItem(key)!)
      const original = data.connectionProfiles.chat[0]
      data.connectionProfiles.chat.push(...Array.from({ length: 32 }, (_, i) => ({ ...original, id: `scroll-${i}`, name: `滚动组 ${String(i).padStart(2, '0')}/模板` })))
      localStorage.setItem(key, JSON.stringify(data))
    })
    await page.reload()
    await settings(page, 'chat')
    const host = page.locator('#chatProfileSelect').locator('..')
    await host.locator('.custom-select-trigger').click()
    const menu = host.locator('.custom-select-menu')
    const group = host.getByRole('button', { name: /滚动组 20$/ })
    await group.scrollIntoViewIfNeeded()
    const before = await menu.evaluate((el) => el.scrollTop)
    expect(before).toBeGreaterThan(100)
    await group.click()
    await expect(group).toHaveAttribute('aria-expanded', 'true')
    expect(Math.abs(await menu.evaluate((el) => el.scrollTop) - before)).toBeLessThan(3)
    await group.click()
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    expect(Math.abs(await menu.evaluate((el) => el.scrollTop) - before)).toBeLessThan(3)
  })
  test(`${version}: export initially selects all, clear initially selects none`, async ({
    page,
  }, testInfo) => {
    await seed(page, url)
    await settings(page, 'data')
    await page.locator('#exportWorkspace').click()
    for (const key of ['chat', 'image', 'config'])
      await expect(page.locator(`[data-data-scope="${key}"]`)).toBeChecked()
    await page.locator('#cancelDataScope').click()
    await page.locator('#resetLocalData').click()
    for (const key of ['chat', 'image', 'config'])
      await expect(page.locator(`[data-data-scope="${key}"]`)).not.toBeChecked()
    await expect(page.locator('#confirmDataScope')).toBeDisabled()
    await page.setViewportSize({ width: 420, height: 860 })
    await page.screenshot({
      path: testInfo.outputPath('scopes.png'),
    })
  })
  for (const scope of scopes) {
    test(`${version}: export ${scope} has exactly selected records and assets`, async ({
      page,
    }) => {
      page.on('dialog', (dialog) => dialog.accept())
      await seed(page, url)
      await settings(page, 'data')
      await page.locator('#exportWorkspace').click()
      const download = page.waitForEvent('download')
      await chooseDataScope(page, scope)
      const payload = readBackup(
          await readFile((await (await download).path())!),
        ) as any,
        selected = keys(scope)
      expect(payload.scope).toBe(scope)
      expect(payload.conversations?.length || 0).toBe(
        selected.includes('chat') ? 1 : 0,
      )
      expect(payload.imageHistory?.length || 0).toBe(
        selected.includes('image') ? 2 : 0,
      )
      expect(!!payload.apiConfig).toBe(selected.includes('config'))
      const ids = [
        ...new Set([
          ...(selected.includes('chat') ? ['x', 'a'] : []),
          ...(selected.includes('image') ? ['a', 'b', 'z'] : []),
          ...(selected.includes('config') ? ['t'] : []),
        ]),
      ].sort()
      expect(payload.images.map((item: any) => item.id).sort()).toEqual(ids)
    })
    test(`${version}: clear ${scope} preserves unselected records and shared assets on reload`, async ({
      page,
    }) => {
      page.on('dialog', (dialog) => dialog.accept())
      await seed(page, url)
      await settings(page, 'data')
      await page.locator('#resetLocalData').click()
      await chooseDataScope(page, scope)
      await expect(page.locator('#settingsBackdrop')).toBeHidden()
      await page.reload()
      const current = await state(page),
        items = await records(page),
        selected = keys(scope)
      expect(
        current.conversations.some((item: any) => item.id === 'chat'),
      ).toBe(!selected.includes('chat'))
      expect(
        items.filter((item) => item.type === 'generation-batch').length,
      ).toBe(selected.includes('image') ? 0 : 2)
      expect(current.settings.chatApiKey).toBe(
        selected.includes('config') ? '' : 'test-old',
      )
      for (const id of ['x', 'a', 'b', 'z', 't']) {
        const keep =
          (['x', 'a'].includes(id) && !selected.includes('chat')) ||
          (['a', 'b', 'z'].includes(id) && !selected.includes('image')) ||
          (id === 't' && !selected.includes('config'))
        expect(
          items.some((item) => item.id === id),
          `asset ${id}`,
        ).toBe(keep)
      }
    })
  }
  test(`${version}: imported config merges incoming identities and survives cancel and reload`, async ({
    page,
  }) => {
    await seed(page, url)
    await settings(page, 'data')
    page.on('dialog', (dialog) =>
      dialog.type() === 'prompt'
        ? dialog.accept('合并')
        : dialog.message().includes('是否保存')
          ? dialog.dismiss()
          : dialog.accept(),
    )
    const payload = {
      version: 12,
      scope: 'config',
      images: [],
      apiConfig: {
        settings: {
          chatBaseUrl: 'https://import.example/v1',
          chatApiKey: 'import-key',
          chatModel: 'import-model',
          imagePromptTemplates: [
            {
              id: 'prompt',
              name: '导入/模板',
              prompt: 'new',
              referenceImageIds: [],
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        },
        connectionProfiles: {
          chat: [
            {
              id: 'old',
              name: '导入/分组/模板',
              baseUrl: 'https://import.example/v1',
              apiKey: 'import-key',
              model: 'import-model',
              models: ['import-model'],
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        },
        activeConnectionProfiles: { chat: 'old' },
        modelCatalog: { chat: ['import-model'] },
      },
    }
    await page.locator('#workspaceImportFile').setInputFiles({
      name: 'config.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(payload)),
    })
    await page.locator('#settings-tab-chat').click()
    await expect(page.locator('#chatModel')).toHaveValue('import-model')
    await page.locator('#chatModel').focus()
    await expect(page.locator('.model-dropdown:visible')).toContainText(
      'import-model',
    )
    await expect(page.locator('.model-dropdown:visible')).not.toContainText(
      'chat-extra',
    )
    await page.locator('#settingsTitle').click()
    await page.locator('#chatModel').fill('unsaved')
    await page.locator('#closeSettings').click()
    await page.reload()
    const current = await state(page)
    expect(current.settings.chatModel).toBe('import-model')
    expect(current.settings.chatApiKey).toBe('import-key')
    expect(
      current.settings.imagePromptTemplates.find(
        (item: any) => item.id === 'prompt',
      ).prompt,
    ).toBe('new')
    expect(current.connectionProfiles.chat).toHaveLength(3)
    expect(
      current.connectionProfiles.chat.find((item: any) => item.id === 'old')
        .name,
    ).toBe('导入/分组/模板')
    expect(
      current.conversations.find((item: any) => item.id === 'chat').messages[0]
        .content,
    ).toBe('old message')
    expect(
      (await records(page)).filter((item) => item.type === 'generation-batch'),
    ).toHaveLength(2)
  })
  for (const scope of scopes) {
    test(`${version}: import ${scope} immediately merges only selected scopes and survives cancel`, async ({
      page,
    }) => {
      await seed(page, url)
      await settings(page, 'data')
      page.on('dialog', (dialog) =>
        dialog.type() === 'prompt'
          ? dialog.accept('合并')
          : dialog.message().includes('是否保存')
            ? dialog.dismiss()
            : dialog.accept(),
      )
      const selected = keys(scope)
      const payload = {
        version: 12,
        scope,
        conversations: [
          {
            id: 'chat',
            title: 'imported chat',
            createdAt: 1,
            messages: [
              {
                id: 'msg',
                role: 'user',
                content: 'imported message',
                imageIds: [],
                createdAt: 1,
              },
            ],
          },
          {
            id: 'new-chat',
            title: 'new chat',
            createdAt: 2,
            messages: [
              {
                id: 'new-msg',
                role: 'user',
                content: 'new message',
                imageIds: [],
                createdAt: 2,
              },
            ],
          },
        ],
        activeConversationId: 'chat',
        images:
          selected.includes('image') || selected.includes('chat')
            ? [
                {
                  id: 'a',
                  type: 'image',
                  src:
                    'data:image/svg+xml,' +
                    encodeURIComponent(
                      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text>imported a</text></svg>',
                    ),
                  createdAt: 2,
                  favoriteFolderIds: ['c'],
                },
              ]
            : [],
        imageHistory: [
          {
            id: 'batch-a',
            batchId: 'batch-a',
            type: 'generation-batch',
            imageIds: ['a'],
            referenceImageIds: [],
            imageCount: 1,
            prompt: 'imported image',
            config: { model: 'image-old', count: 1 },
            createdAt: 2,
            startedAt: 2,
          },
        ],
        imageTasks: [
          {
            id: 'failed',
            type: 'generation-task',
            status: 'error',
            prompt: 'imported task',
            config: { model: 'image-old', count: 1 },
            referenceImageIds: [],
            favoriteFolderIds: ['c'],
            startedAt: 2,
            finishedAt: 3,
          },
        ],
        favoriteFolders: [
          { id: 'c', name: 'imported folder', isDefault: true },
        ],
        apiConfig: {
          settings: { chatApiKey: 'imported-key', chatModel: 'imported-model' },
        },
      }
      await page.locator('#workspaceImportFile').setInputFiles({
        name: 'scoped.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(payload)),
      })
      await expect(page.locator('#toast')).toContainText(/已.*导入/)
      await page.locator('#closeSettings').click()
      await page.reload()
      const current = await state(page),
        items = await records(page)
      expect(
        current.conversations.find((item: any) => item.id === 'chat')
          .messages[0].content,
      ).toBe(selected.includes('chat') ? 'imported message' : 'old message')
      expect(
        current.conversations.some((item: any) => item.id === 'new-chat'),
      ).toBe(selected.includes('chat'))
      expect(items.find((item) => item.id === 'batch-a').prompt).toBe(
        selected.includes('image') ? 'imported image' : 'a',
      )
      expect(
        items.filter((item) => item.type === 'generation-batch'),
      ).toHaveLength(2)
      expect(items.find((item) => item.id === 'failed').prompt).toBe(
        selected.includes('image') ? 'imported task' : 'failed task',
      )
      expect(current.settings.chatApiKey).toBe(
        selected.includes('config') ? 'imported-key' : 'test-old',
      )
      if (selected.includes('config'))
        expect(current.activeConnectionProfiles.chat).toBe('')
      if (selected.includes('image')) {
        const importedImageId = items.find((item) => item.id === 'batch-a')
          .imageIds[0]
        expect(
          items.find((item) => item.id === importedImageId).favoriteFolderIds,
        ).toEqual(['c'])
        if (selected.includes('chat')) expect(importedImageId).toBe('a')
        else {
          expect(importedImageId).not.toBe('a')
          expect(
            items.find((item) => item.id === 'a').favoriteFolderIds.sort(),
          ).toEqual(['c', 'other'])
        }
        expect(items.filter((item) => item.id === 'a')).toHaveLength(1)
        expect(items.find((item) => item.id === 'b').favoriteFolderIds).toEqual(
          ['other'],
        )
      } else {
        expect(
          items.find((item) => item.id === 'a').favoriteFolderIds.sort(),
        ).toEqual(['c', 'other'])
      }
    })
  }
  test(`${version}: bulk favorites append idempotently and remove only current membership`, async ({
    page,
  }) => {
    await seed(page, url)
    const selectFirst = async () => {
      const first = page.locator('.history-select').first()
      await first.locator('..').hover()
      await first.check()
    }
    for (let i = 0; i < 2; i++) {
      await selectFirst()
      await page.locator('#historySelectAll').click()
      await page.locator('#historyFavoriteSelected').click()
      await page.getByRole('checkbox', { name: '收藏到 目标收藏夹' }).check()
      await expect(page.locator('#removeFavoriteFolderChoices')).toBeHidden()
      await page.locator('#saveFavoriteFolderChoices').click()
      await expect(page.locator('#favoriteFolderBackdrop')).toBeHidden()
      const data = await records(page)
      for (const id of ['a', 'b', 'failed'])
        expect(
          data.find((item) => item.id === id).favoriteFolderIds.sort(),
        ).toEqual(['c', 'other'])
    }
    await page.locator('[data-history-library="favorites"]').click()
    await page
      .locator('.favorite-folder-card')
      .filter({ hasText: '目标收藏夹' })
      .locator('.favorite-folder-open')
      .click()
    await selectFirst()
    await page.locator('#historySelectAll').click()
    await expect(page.locator('#historyFavoriteSelected')).toHaveText(
      '从当前收藏夹移除',
    )
    await page.locator('#historyFavoriteSelected').click()
    await expect(page.locator('#toast')).toContainText('已从当前收藏夹移除')
    await expect(page.locator('#historySelectionBar')).toBeHidden()
    await page.reload()
    const data = await records(page)
    for (const id of ['a', 'b', 'failed'])
      expect(data.find((item) => item.id === id).favoriteFolderIds).toEqual([
        'other',
      ])
    expect(
      data.filter((item) => item.type === 'generation-batch'),
    ).toHaveLength(2)
    expect(data.find((item) => item.id === 'z').favoriteFolderIds).toEqual([
      'other',
    ])
  })
}
