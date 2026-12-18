import { test, expect, type Page } from '@playwright/test'

const api = 'https://search.test/v1'
const citation = (url: string, title: string) => ({
  type: 'url_citation',
  url_citation: { url, title, start_index: 0, end_index: 1 },
})

async function open(page: Page, url: string, settings = {}) {
  await page.goto(url)
  await page.evaluate(
    ({ settings, api }) => {
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: {
            demoMode: false,
            chatBaseUrl: api,
            chatApiKey: 'test',
            chatModel: 'search-model',
            chatStream: false,
            chatWebSearch: true,
            chatImageTools: false,
            ...settings,
          },
          activeConversationId: 'a',
          conversations: [
            { id: 'a', title: '联网', createdAt: 1, messages: [] },
          ],
        }),
      )
    },
    { settings, api },
  )
  await page.reload()
  await page.locator('[data-view="chat"]').click()
  await expect(page.locator('#messageInput')).toBeVisible()
}

async function send(page: Page, text = '查一下') {
  await page.locator('#messageInput').fill(text)
  await page.locator('#sendButton').click()
  await expect(page.locator('#sendButton')).toHaveAttribute('data-mode', 'send')
}

async function waitSavedMessages(page: Page, count: number, last: string) {
  await page.waitForFunction(
    ({ count, last }) => {
      const raw = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      const conversation = raw.conversations?.find(
        (item: any) => item.id === raw.activeConversationId,
      )
      const messages = conversation?.messages || []
      return messages.length >= count && messages.at(-1)?.content === last
    },
    { count, last },
  )
}

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(
    version + ' 联网方式只发送所选字段, 关闭联网不发送',
    async ({ page }) => {
      const bodies: any[] = []
      await page.route(api + '/chat/completions', (route) => {
        bodies.push(route.request().postDataJSON())
        return route.fulfill({
          json: { choices: [{ message: { content: '好的' } }] },
        })
      })
      await open(page, url)
      const mode = page.locator('#chatWebSearchMode')
      await expect(mode).toHaveValue('web_search_options')
      await expect(mode).toBeEnabled()
      await send(page)
      await mode.selectOption('web_search', { force: true })
      await send(page)
      await mode.selectOption('deepseek', { force: true })
      await send(page)
      await page
        .locator('#chatWebSearch')
        .evaluate((el: HTMLInputElement) => el.click())
      await expect(mode).toBeDisabled()
      await send(page)
      expect(bodies[0].web_search_options).toEqual({})
      expect(bodies[0].tools).toBeUndefined()
      expect(bodies[1].web_search_options).toBeUndefined()
      expect(bodies[1].tools).toEqual([{ type: 'web_search' }])
      expect(bodies[2].tools).toEqual([
        { type: 'deepseek_web_search' },
        { type: 'deepseek_read_url' },
      ])
      expect(bodies[2].web_search_options).toBeUndefined()
      expect(bodies[3].tools).toBeUndefined()
      expect(bodies[3].web_search_options).toBeUndefined()
      await page.reload()
      await page.locator('[data-view="chat"]').click()
      await expect(page.locator('#chatWebSearchMode')).toHaveValue('deepseek')
    },
  )

  test(version + ' 切换对话时恢复各自的联网方式', async ({ page }) => {
    await page.route(api + '/chat/completions', (route) =>
      route.fulfill({
        json: { choices: [{ message: { content: '好的' } }] },
      }),
    )
    await open(page, url, { chatWebSearchMode: 'deepseek' })
    await send(page, '对话一')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('好的')
    await page.locator('#newChatButton').click()
    await expect(page.locator('#chatWebSearchMode')).toHaveValue('deepseek')
    await page
      .locator('#chatWebSearchMode')
      .selectOption('web_search', { force: true })
    await send(page, '对话二')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('好的')
    await page.locator('.conversation-item', { hasText: '联网' }).click()
    await expect(page.locator('#chatWebSearchMode')).toHaveValue('deepseek')
    await page.locator('.conversation-item', { hasText: '对话二' }).click()
    await expect(page.locator('#chatWebSearchMode')).toHaveValue('web_search')
  })

  test(version + ' Agent 生图时联网工具并入 tools', async ({ page }) => {
    const bodies: any[] = []
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({
        json: {
          choices: [
            {
              message: {
                content: '答复',
                annotations: [citation('https://a.test/1', '甲')],
              },
            },
          ],
        },
      })
    })
    await open(page, url, {
      chatImageTools: true,
      chatWebSearchMode: 'deepseek',
      imageBaseUrl: api,
      imageApiKey: 'test',
    })
    await send(page)
    const tools = bodies[0].tools.map((tool: any) => tool.type)
    expect(tools[0]).toBe('function')
    expect(tools.slice(-2)).toEqual([
      'deepseek_web_search',
      'deepseek_read_url',
    ])
    expect(bodies[0].tool_choice).toBe('auto')
    expect(bodies[0].web_search_options).toBeUndefined()
    await expect(
      page.locator('.message.assistant .message-sources a'),
    ).toHaveText(['甲'])
  })

  test(version + ' 联网报错原样显示, 不关闭联网也不重发', async ({ page }) => {
    let count = 0
    await page.route(api + '/chat/completions', (route) => {
      count++
      return route.fulfill({
        status: 422,
        json: { error: { message: '上游不支持 web_search' } },
      })
    })
    await open(page, url, { chatWebSearchMode: 'web_search' })
    await send(page)
    await expect(
      page.locator('.message.assistant .message-error'),
    ).toContainText('上游不支持 web_search')
    expect(count).toBe(1)
    await expect(page.locator('#chatWebSearch')).toBeChecked()
    await expect(page.locator('body')).not.toContainText('已关闭联网')
  })

  for (const stream of [false, true]) {
    test(
      version + ' 来源去重显示并在刷新后保留 ' + stream,
      async ({ page }) => {
        await page.route(api + '/chat/completions', (route) => {
          const annotations = [
            citation('https://a.test/1', '甲'),
            citation('https://b.test/2', '乙'),
            citation('https://a.test/1', '甲'),
          ]
          if (!stream)
            return route.fulfill({
              json: {
                choices: [{ message: { content: '结论', annotations } }],
              },
            })
          const chunks = [
            { choices: [{ delta: { reasoning_content: '想' } }] },
            {
              choices: [
                {
                  delta: {
                    content: '',
                    annotations: annotations.slice(0, 2),
                    server_tool_calls: [
                      {
                        index: 0,
                        reasoning_content: '想',
                        calls: [
                          {
                            id: 's1',
                            type: 'deepseek_web_search',
                            sources: [],
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
            {
              choices: [
                {
                  delta: { content: '结论', annotations: annotations.slice(2) },
                },
              ],
            },
          ]
          return route.fulfill({
            contentType: 'text/event-stream',
            body:
              chunks
                .map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n')
                .join('') + 'data: [DONE]\n\n',
          })
        })
        await open(page, url, {
          chatStream: stream,
          chatWebSearchMode: 'deepseek',
        })
        await send(page)
        const links = page.locator('.message.assistant .message-sources a')
        await expect(links).toHaveText(['甲', '乙'])
        await expect(links.first()).toHaveAttribute('href', 'https://a.test/1')
        await expect(
          page.locator('.message.assistant .message-text'),
        ).toContainText('结论')
        await page.reload()
        await page.locator('[data-view="chat"]').click()
        await expect(
          page.locator('.message.assistant .message-sources a'),
        ).toHaveText(['甲', '乙'])
      },
    )
  }

  const moduleCors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  }
  type ModuleHandlers = {
    search?: (body: any) => { status?: number; payload: any }
    read?: (body: any) => { status?: number; payload: any }
    health?: { status?: number; payload: any }
    searchAbort?: boolean
  }
  async function routeModule(
    page: Page,
    module: string,
    handlers: ModuleHandlers,
  ) {
    const calls = { search: [] as any[], read: [] as any[], health: [] as any[] }
    await page.route(module + '/**', (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: moduleCors })
      const path = new URL(request.url()).pathname.replace(/^\//, '').replace(/^websearch\//, '')
      if (path === 'search') {
        if (handlers.searchAbort) return route.abort('connectionrefused')
        const body = request.postDataJSON()
        calls.search.push(body)
        const result = handlers.search?.(body) || {
          payload: { results: [] },
        }
        return route.fulfill({
          status: result.status || 200,
          headers: moduleCors,
          json: result.payload,
        })
      }
      if (path === 'read') {
        const body = request.postDataJSON()
        calls.read.push(body)
        const result = handlers.read?.(body) || { payload: {} }
        return route.fulfill({
          status: result.status || 200,
          headers: moduleCors,
          json: result.payload,
        })
      }
      if (path === 'health') {
        calls.health.push(request.method())
        const result = handlers.health || {
          payload: {
            ok: true,
            service: 'orbit-web-search',
            version: 1,
            provider: 'searxng',
          },
        }
        return route.fulfill({
          status: result.status || 200,
          headers: moduleCors,
          json: result.payload,
        })
      }
      return route.fulfill({ status: 404, headers: moduleCors, json: {} })
    })
    return calls
  }

  test(version + ' 联网服务地址自动追加 /websearch 并保留历史', async ({
    page,
  }) => {
    const paths: string[] = []
    await page.route('https://search-module.test/**', (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: moduleCors })
      const path = new URL(request.url()).pathname
      paths.push(path)
      if (path.endsWith('/websearch/health')) {
        return route.fulfill({
          headers: moduleCors,
          json: {
            ok: true,
            service: 'orbit-web-search',
            version: 1,
            provider: 'searxng',
          },
        })
      }
      return route.fulfill({ status: 404, headers: moduleCors, json: {} })
    })
    await open(page, url, { chatWebSearchMode: 'web_search_options' })
    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    await page
      .locator('#settingsChatWebSearchMode')
      .selectOption('module', { force: true })
    await expect(page.locator('#webSearchHistoryToggle')).toBeDisabled()
    await page
      .locator('#webSearchModuleUrl')
      .fill('https://search-module.test/private-key')
    await page.locator('#testWebSearchModule').click()
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '连接成功，搜索源 searxng',
    )
    expect(paths).toEqual(['/private-key/websearch/health'])
    await page
      .locator('#webSearchModuleUrl')
      .fill('https://search-module.test/private-key/websearch/')
    await page.locator('#testWebSearchModule').click()
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '连接成功，搜索源 searxng',
    )
    expect(paths[paths.length - 1]).toBe('/private-key/websearch/health')
    expect(paths.some((path) => path.includes('/websearch/websearch'))).toBe(
      false,
    )
    await expect(page.locator('#webSearchHistoryToggle')).toBeEnabled()
    await page.locator('#webSearchHistoryToggle').click()
    const menu = page.locator('#webSearchHistoryMenu')
    await expect(menu).toBeVisible()
    await expect(menu.locator('.proxy-history-item')).toHaveCount(2)
    await menu.locator('.proxy-history-select').nth(1).click()
    await expect(page.locator('#webSearchModuleUrl')).toHaveValue(
      'https://search-module.test/private-key',
    )
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '尚未测试联网服务',
    )
    const stored = await page.evaluate(() =>
      JSON.parse(
        localStorage.getItem('orbit-web-search-url-history-v1') || '[]',
      ),
    )
    expect(stored).toEqual([
      'https://search-module.test/private-key',
      'https://search-module.test/private-key/websearch',
    ])
  })

  const toolCallResponse = (
    calls: { id: string; name: string; arguments: Record<string, unknown> }[],
    content: string | null = null,
  ) => ({
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function',
            function: {
              name: call.name,
              arguments: JSON.stringify(call.arguments),
            },
          })),
        },
      },
    ],
  })
  const textResponse = (content: string) => ({
    choices: [{ message: { role: 'assistant', content } }],
  })

  test(version + ' 外部模块由模型决定调用搜索工具并回传结果', async ({
    page,
  }) => {
    const bodies: any[] = []
    let turn = 0
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        payload: {
          query: '今天新闻',
          provider: 'searxng',
          results: [
            {
              title: '结果甲',
              url: 'https://r.test/1',
              snippet: '摘要甲 &amp; 内容',
            },
            { title: '结果乙', url: 'https://r.test/2', snippet: '摘要乙' },
            { title: '重复甲', url: 'https://r.test/1', snippet: '重复' },
          ],
        },
      }),
    })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      return route.fulfill({
        json:
          index === 0
            ? toolCallResponse([
                {
                  id: 'call_search_1',
                  name: 'web_search',
                  arguments: { query: '今天新闻' },
                },
              ])
            : textResponse('根据资料回答 [1]'),
      })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test/',
    })
    await send(page, '今天新闻')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('根据资料回答')
    expect(calls.search).toEqual([{ q: '今天新闻', count: 5 }])
    expect(bodies).toHaveLength(2)
    const toolNames = (bodies[0].tools || []).map(
      (tool: any) => tool.function?.name,
    )
    expect(toolNames).toEqual(['web_search', 'read_url'])
    expect(bodies[0].tools[0].type).toBe('function')
    expect(bodies[0].web_search_options).toBeUndefined()
    expect(bodies[0].tool_choice).toBe('auto')
    const firstSystem = bodies[0].messages
      .filter((message: any) => message.role === 'system')
      .map((message: any) => message.content)
      .join('\n')
    expect(firstSystem).not.toContain('【当前本地时间】')
    expect(firstSystem).toContain('【联网工具】')
    expect(firstSystem).toContain('当前日期或时间')
    expect(firstSystem).not.toContain('直接使用上面的当前本地时间回答')
    expect(firstSystem).not.toContain('结果甲')
    expect(
      bodies[0].messages.find((message: any) => message.role === 'user')
        .content,
    ).toBe('今天新闻')
    const secondMessages = bodies[1].messages
    const assistantToolCall = secondMessages.find(
      (message: any) =>
        message.role === 'assistant' && message.tool_calls?.length,
    )
    expect(assistantToolCall.tool_calls[0].function.name).toBe('web_search')
    const toolResult = secondMessages.find(
      (message: any) =>
        message.role === 'tool' && message.tool_call_id === 'call_search_1',
    )
    expect(toolResult.content).toContain('[1] 结果甲')
    expect(toolResult.content).toContain('https://r.test/1')
    expect(toolResult.content).toContain('摘要甲')
    expect(toolResult.content).toContain('[2] 结果乙')
    expect(toolResult.content).not.toContain('重复甲')
    expect(
      (bodies[1].tools || []).map((tool: any) => tool.function?.name),
    ).toEqual(['web_search', 'read_url'])
    const links = page.locator('.message.assistant .message-sources a')
    await expect(links).toHaveText(['结果甲', '结果乙'])
    await expect(links.first()).toHaveAttribute('href', 'https://r.test/1')
  })

  test(version + ' 外部模块询问时间时由模型调用搜索工具', async ({
    page,
  }) => {
    const bodies: any[] = []
    let turn = 0
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        payload: {
          query: '现在 北京时间',
          provider: 'searxng',
          results: [
            {
              title: '当前时间',
              url: 'https://time.test/now',
              snippet: '北京时间 15:30',
            },
          ],
        },
      }),
    })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      return route.fulfill({
        json:
          index === 0
            ? toolCallResponse([
                {
                  id: 'call_time_1',
                  name: 'web_search',
                  arguments: { query: '现在 北京时间' },
                },
              ])
            : textResponse('搜索到的北京时间是 15:30 [1]'),
      })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
    })
    await send(page, '现在什么时间？')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('搜索到的北京时间是 15:30')
    expect(calls.search).toEqual([{ q: '现在 北京时间', count: 5 }])
    expect(bodies).toHaveLength(2)
    const serialized = JSON.stringify(bodies[0])
    expect(serialized).not.toContain('【当前本地时间】')
    expect(serialized).not.toContain('latest_reminder')
    const toolResult = bodies[1].messages.find(
      (message: any) => message.tool_call_id === 'call_time_1',
    )
    expect(toolResult.content).toContain('北京时间 15:30')
    await expect(
      page.locator('.message.assistant .message-sources a'),
    ).toHaveText(['当前时间'])
  })

  test(version + ' 外部模块支持多轮搜索和读取网页', async ({ page }) => {
    const bodies: any[] = []
    let turn = 0
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        payload: {
          results: [
            { title: '结果甲', url: 'https://r.test/1', snippet: '摘要甲' },
          ],
        },
      }),
      read: () => ({
        payload: {
          url: 'https://page.test/a',
          title: '网页标题',
          content: '网页正文内容',
          truncated: false,
        },
      }),
    })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      if (index === 0)
        return route.fulfill({
          json: toolCallResponse([
            {
              id: 'call_search_1',
              name: 'web_search',
              arguments: { query: 'Orbit 新闻', count: 3 },
            },
          ]),
        })
      if (index === 1)
        return route.fulfill({
          json: toolCallResponse([
            {
              id: 'call_read_1',
              name: 'read_url',
              arguments: { url: 'https://page.test/a' },
            },
          ]),
        })
      return route.fulfill({ json: textResponse('结合网页的回答') })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
    })
    await send(page, '查一下 Orbit 最新消息 https://page.test/a')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('结合网页的回答')
    expect(calls.search).toEqual([{ q: 'Orbit 新闻', count: 3 }])
    expect(calls.read).toEqual([{ url: 'https://page.test/a' }])
    expect(bodies).toHaveLength(3)
    const thirdMessages = bodies[2].messages
    const searchResult = thirdMessages.find(
      (message: any) => message.tool_call_id === 'call_search_1',
    )
    expect(searchResult.content).toContain('https://r.test/1')
    const readResult = thirdMessages.find(
      (message: any) => message.tool_call_id === 'call_read_1',
    )
    expect(readResult.content).toContain('[2] 网页标题')
    expect(readResult.content).toContain('网页正文内容')
    const links = page.locator('.message.assistant .message-sources a')
    await expect(links).toHaveText(['结果甲', '网页标题'])
  })

  for (const stream of [false, true]) {
    test(
      version + ' 外部模块解析正文里的 DSML 工具调用且不显示标记 ' + stream,
      async ({ page }) => {
        const bodies: any[] = []
        let turn = 0
        const calls = await routeModule(page, 'https://search-module.test', {
          search: () => ({
            payload: {
              results: [
                { title: '日本首相', url: 'https://r.test/1', snippet: '高市早苗' },
              ],
            },
          }),
          read: () => ({
            payload: {
              url: 'https://page.test/a',
              title: '日本首相网页',
              content: '高市早苗是日本现任首相',
              truncated: false,
            },
          }),
        })
        const searchMarkup = `好的，我来查一下。
<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="web_search">
<｜｜DSML｜｜ parameter name="query" string="true">现在日本首相是谁</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`
        const readMarkup = `我再读一下。
<｜｜DSML｜｜ invoke name="read_url">
<｜｜DSML｜｜ parameter name="url" string="true">https://page.test/a</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>`
        const finalAnswer = '根据搜索结果，现任首相是高市早苗 [1]'
        const streamBody = (chunks: string[]) =>
          chunks
            .map(
              (content) =>
                'data: ' +
                JSON.stringify({ choices: [{ delta: { content } }] }) +
                '\n\n',
            )
            .join('') + 'data: [DONE]\n\n'
        await page.route(api + '/chat/completions', (route) => {
          bodies.push(route.request().postDataJSON())
          const index = turn++
          if (!stream) {
            const content =
              index === 0
                ? searchMarkup
                : index === 1
                  ? readMarkup
                  : finalAnswer
            return route.fulfill({ json: textResponse(content) })
          }
          const chunks =
            index === 0
              ? [
                  '好的，我来查一下。\n<｜｜DS',
                  'ML｜｜ calls>\n<｜｜DSML｜｜ invoke name="web_search">\n<｜｜DSML｜｜ parameter name="query" string="true">现在日本首相是谁</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>',
                ]
              : index === 1
                ? [
                    '我再读一下。\n<｜｜DSML｜｜ invoke name="read_url">\n<｜｜DSML｜｜ parameter name="url" string="true">https://page.test/a</｜｜DSML｜｜ parameter>\n</｜｜DSML',
                    '｜｜ invoke>',
                  ]
                : ['根据搜索结果，', '现任首相是高市早苗 [1]']
          return route.fulfill({
            contentType: 'text/event-stream',
            body: streamBody(chunks),
          })
        })
        await open(page, url, {
          chatStream: stream,
          chatWebSearchMode: 'module',
          webSearchModuleUrl: 'https://search-module.test',
        })
        await send(page, '查一下现在日本首相是谁')
        await expect(
          page.locator('.message.assistant .message-text'),
        ).toContainText('现任首相是高市早苗')
        expect(calls.search).toEqual([{ q: '现在日本首相是谁', count: 5 }])
        expect(calls.read).toEqual([{ url: 'https://page.test/a' }])
        expect(bodies).toHaveLength(3)
        const secondMessages = bodies[1].messages
        const assistantToolCall = secondMessages.find(
          (message: any) =>
            message.role === 'assistant' && message.tool_calls?.length,
        )
        expect(assistantToolCall.tool_calls[0].function.name).toBe(
          'web_search',
        )
        expect(assistantToolCall.tool_calls[0].id).toMatch(/^call_dsml_/)
        const toolResult = secondMessages.find(
          (message: any) =>
            message.role === 'tool' &&
            message.tool_call_id === assistantToolCall.tool_calls[0].id,
        )
        expect(toolResult.content).toContain('[1] 日本首相')
        const assistantText = await page
          .locator('.message.assistant')
          .innerText()
        expect(assistantText).not.toMatch(/DSML|<｜|invoke|parameter/)
        const answerText = await page
          .locator('.message.assistant .message-text')
          .innerText()
        expect(answerText).not.toContain('我来查一下')
        expect(answerText).not.toContain('我再读一下')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('联网搜索')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('读取网页')
        await expect(
          page.locator('.message.assistant .message-sources a'),
        ).toHaveText(['日本首相', '日本首相网页'])
      },
    )
  }

  for (const stream of [false, true]) {
    test(
      version + ' 联网工具步骤保留并在等待下一轮时持续显示进度 ' + stream,
      async ({ page }) => {
        let resolveSearch!: () => void
        let resolveNextRound!: () => void
        let resolveRead!: () => void
        const searchGate = new Promise<void>((resolve) => {
          resolveSearch = resolve
        })
        const nextRoundGate = new Promise<void>((resolve) => {
          resolveNextRound = resolve
        })
        const readGate = new Promise<void>((resolve) => {
          resolveRead = resolve
        })
        let searchStarted!: () => void
        let nextRoundStarted!: () => void
        let readStarted!: () => void
        const searchStartedPromise = new Promise<void>((resolve) => {
          searchStarted = resolve
        })
        const nextRoundStartedPromise = new Promise<void>((resolve) => {
          nextRoundStarted = resolve
        })
        const readStartedPromise = new Promise<void>((resolve) => {
          readStarted = resolve
        })
        await page.route('https://search-module.test/**', async (route) => {
          const request = route.request()
          if (request.method() === 'OPTIONS')
            return route.fulfill({ status: 204, headers: moduleCors })
          const path = new URL(request.url()).pathname.replace(/^\//, '').replace(/^websearch\//, '')
          if (path === 'search') {
            searchStarted()
            await searchGate
            return route.fulfill({
              headers: moduleCors,
              json: {
                results: [
                  {
                    title: '时间网页',
                    url: 'https://page.test/a',
                    snippet: '摘要',
                  },
                ],
              },
            })
          }
          if (path === 'read') {
            readStarted()
            await readGate
            return route.fulfill({
              headers: moduleCors,
              json: {
                url: 'https://page.test/a',
                title: '时间网页',
                content: '北京时间 16:12',
                truncated: false,
              },
            })
          }
          return route.fulfill({ status: 404, headers: moduleCors, json: {} })
        })
        let turn = 0
        await page.route(api + '/chat/completions', async (route) => {
          const index = turn++
          if (index === 0)
            return route.fulfill({
              json: toolCallResponse([
                {
                  id: 'call_search_1',
                  name: 'web_search',
                  arguments: { query: '现在什么时间' },
                },
              ]),
            })
          if (index === 1) {
            nextRoundStarted()
            await nextRoundGate
            return route.fulfill({
              json: toolCallResponse([
                {
                  id: 'call_read_1',
                  name: 'read_url',
                  arguments: { url: 'https://page.test/a' },
                },
              ]),
            })
          }
          return route.fulfill({ json: textResponse('现在是 16:12 [2]') })
        })
        await open(page, url, {
          chatStream: stream,
          chatWebSearchMode: 'module',
          webSearchModuleUrl: 'https://search-module.test',
        })
        await page.locator('#messageInput').fill('现在什么时间')
        await page.locator('#sendButton').click()
        await searchStartedPromise
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('联网搜索')
        await expect(page.locator('.agent-activity')).toBeVisible()
        await expect(page.locator('.agent-activity')).toContainText(
          '正在联网搜索',
        )
        resolveSearch()
        await nextRoundStartedPromise
        await expect(page.locator('.agent-activity')).toBeVisible()
        await expect(page.locator('.agent-activity')).toContainText('正在思考')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('现在什么时间')
        resolveNextRound()
        await readStartedPromise
        await expect(page.locator('.agent-activity')).toContainText(
          '正在读取网页',
        )
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('联网搜索')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('读取网页')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('https://page.test/a')
        resolveRead()
        await expect(page.locator('#sendButton')).toHaveAttribute(
          'data-mode',
          'send',
        )
        await expect(
          page.locator('.message.assistant .message-text'),
        ).toContainText('现在是 16:12')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('联网搜索')
        await expect(
          page.locator('.message.assistant .message-steps'),
        ).toContainText('读取网页')
        await expect(page.locator('.agent-activity')).toBeHidden()
      },
    )
  }

  test(version + ' 外部模块搜索失败会如实回传给模型', async ({ page }) => {
    const bodies: any[] = []
    let turn = 0
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        status: 502,
        payload: { error: { message: '搜索服务返回 HTTP 503' } },
      }),
    })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      return route.fulfill({
        json:
          index === 0
            ? toolCallResponse([
                {
                  id: 'call_fail_1',
                  name: 'web_search',
                  arguments: { query: '会失败的搜索' },
                },
              ])
            : textResponse('搜索失败了，暂时查不到'),
      })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
    })
    await send(page, '会失败的搜索')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('搜索失败了，暂时查不到')
    expect(calls.search).toHaveLength(1)
    expect(bodies).toHaveLength(2)
    const toolResult = bodies[1].messages.find(
      (message: any) => message.tool_call_id === 'call_fail_1',
    )
    expect(toolResult.content).toContain('联网搜索失败')
    expect(toolResult.content).toContain('搜索服务返回 HTTP 503')
    await expect(
      page.locator('.message.assistant .message-sources'),
    ).toHaveCount(0)
    await expect(
      page.locator('.message.assistant .message-error'),
    ).toHaveCount(0)
  })

  test(version + ' 外部模块不可达时工具返回错误而不是中断对话', async ({
    page,
  }) => {
    const bodies: any[] = []
    let turn = 0
    await routeModule(page, 'https://search-module.test', { searchAbort: true })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      return route.fulfill({
        json:
          index === 0
            ? toolCallResponse([
                {
                  id: 'call_down_1',
                  name: 'web_search',
                  arguments: { query: '模块没开' },
                },
              ])
            : textResponse('联网模块暂时连不上'),
      })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
    })
    await send(page, '模块没开')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('联网模块暂时连不上')
    expect(bodies).toHaveLength(2)
    const toolResult = bodies[1].messages.find(
      (message: any) => message.tool_call_id === 'call_down_1',
    )
    expect(toolResult.content).toContain('无法连接联网服务')
  })

  test(version + ' 外部模块空结果提示模型不要编造', async ({ page }) => {
    const bodies: any[] = []
    let turn = 0
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        payload: { query: '冷门问题', provider: 'bing', results: [] },
      }),
    })
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      const index = turn++
      return route.fulfill({
        json:
          index === 0
            ? toolCallResponse([
                {
                  id: 'call_empty_1',
                  name: 'web_search',
                  arguments: { query: '冷门问题' },
                },
              ])
            : textResponse('没有找到相关资料'),
      })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
    })
    await send(page, '冷门问题')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('没有找到相关资料')
    expect(calls.search).toEqual([{ q: '冷门问题', count: 5 }])
    expect(bodies).toHaveLength(2)
    const toolResult = bodies[1].messages.find(
      (message: any) => message.tool_call_id === 'call_empty_1',
    )
    expect(toolResult.content).toContain('没有获取到可用结果')
    await expect(
      page.locator('.message.assistant .message-sources'),
    ).toHaveCount(0)
  })

  test(version + ' 外部模块在启用代理时仍直连, 对话接口经代理', async ({
    page,
  }) => {
    const proxyUrl = 'https://proxy.test/private-path'
    const proxyCors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': '*',
    }
    const proxied: any[] = []
    let directApi = 0
    await page.route(proxyUrl + '/**', (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: proxyCors })
      const target = request.headers()['x-orbit-target-url']
      const body = request.postDataJSON()
      proxied.push({ target, body })
      if (target === api + '/chat/completions') {
        const last = body.messages[body.messages.length - 1]
        return route.fulfill({
          headers: proxyCors,
          json:
            last?.role === 'tool'
              ? textResponse('已通过代理回答')
              : toolCallResponse([
                  {
                    id: 'call_proxy_1',
                    name: 'web_search',
                    arguments: { query: '代理搜索问题' },
                  },
                ]),
        })
      }
      return route.fulfill({ status: 500, headers: proxyCors, json: {} })
    })
    const calls = await routeModule(page, 'https://search-module.test', {
      search: () => ({
        payload: {
          query: '代理搜索问题',
          provider: 'searxng',
          results: [
            {
              title: '直连搜索结果',
              url: 'https://r.test/direct',
              snippet: '模块直连',
            },
          ],
        },
      }),
    })
    await page.route(api + '/**', (route) => {
      directApi++
      return route.fulfill({ status: 500, json: {} })
    })
    await open(page, url, {
      chatWebSearchMode: 'module',
      webSearchModuleUrl: 'https://search-module.test',
      proxyEnabled: true,
      proxyUrl,
    })
    await send(page, '代理搜索问题')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('已通过代理回答')
    expect(calls.search).toEqual([{ q: '代理搜索问题', count: 5 }])
    expect(directApi).toBe(0)
    expect(proxied).toHaveLength(2)
    expect(
      proxied.every((item) => item.target === api + '/chat/completions'),
    ).toBe(true)
    const chatRequest = proxied[1]
    const toolResult = chatRequest.body.messages.find(
      (message: any) => message.tool_call_id === 'call_proxy_1',
    )
    expect(toolResult.content).toContain('https://r.test/direct')
    await expect(
      page.locator('.message.assistant .message-sources a'),
    ).toHaveText(['直连搜索结果'])
  })

  test(version + ' 设置页与工具栏同步配置联网搜索并直连测试连接', async ({
    page,
  }) => {
    const proxyUrl = 'https://proxy.test/private-path'
    const proxyRequests: any[] = []
    await page.route(proxyUrl + '/**', (route) => {
      proxyRequests.push({
        url: route.request().url(),
        target: route.request().headers()['x-orbit-target-url'],
      })
      return route.fulfill({ status: 500, json: {} })
    })
    const calls = await routeModule(page, 'https://search-module.test', {
      health: {
        payload: {
          ok: true,
          service: 'orbit-web-search',
          version: 1,
          provider: 'searxng',
        },
      },
    })
    await open(page, url, {
      chatWebSearchMode: 'web_search_options',
      proxyEnabled: true,
      proxyUrl,
    })
    await page.locator('#topbarSettings').click()
    await expect(page.locator('#settings-tab-search')).toHaveCount(0)
    await page.locator('#settings-tab-chat-policy').click()
    await expect(page.locator('#settingsChatWebSearch')).toBeChecked()
    await expect(page.locator('#settingsChatWebSearchMode')).toHaveValue(
      'web_search_options',
    )
    await expect(page.locator('#webSearchModuleField')).toBeHidden()
    await expect(page.locator('#webSearchModuleHelp')).toHaveCount(0)
    const modalText = await page.locator('#settingsBackdrop').innerText()
    expect(modalText).not.toContain('node web-search-server.js')
    expect(modalText).not.toContain('start-search.bat')
    expect(modalText).not.toContain('http://127.0.0.1:8788')
    await page
      .locator('#settingsChatWebSearchMode')
      .selectOption('module', { force: true })
    await expect(page.locator('#webSearchModuleField')).toBeVisible()
    await expect(page.locator('#webSearchModuleUrl')).toHaveValue('')
    await expect(page.locator('#webSearchModuleUrl')).toHaveAttribute(
      'placeholder',
      'https://…',
    )
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '尚未配置联网服务地址',
    )
    await page.locator('#saveSettings').click()
    await expect(page.locator('#settingsBackdrop')).toBeVisible()
    await expect(page.locator('.toast-message')).toContainText(
      '请先填写联网服务地址',
    )
    await page
      .locator('#webSearchModuleUrl')
      .fill('https://search-module.test/')
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '尚未测试联网服务',
    )
    const proxyBeforeTest = proxyRequests.length
    await page.locator('#testWebSearchModule').click()
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '连接成功，搜索源 searxng',
    )
    await expect(page.locator('#webSearchModuleStatus')).toHaveClass(/success/)
    expect(calls.health).toEqual(['GET'])
    expect(proxyRequests.length).toBe(proxyBeforeTest)
    expect(
      proxyRequests.some((item) =>
        String(item.target || '').includes('search-module.test'),
      ),
    ).toBe(false)
    await page.locator('#saveSettings').click()
    await expect(page.locator('#settingsBackdrop')).toBeHidden()
    await expect(page.locator('#chatWebSearchMode')).toHaveValue('module')
    await page.reload()
    await page.locator('[data-view="chat"]').click()
    await expect(page.locator('#chatWebSearchMode')).toHaveValue('module')
    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    await expect(page.locator('#settingsChatWebSearchMode')).toHaveValue(
      'module',
    )
    await expect(page.locator('#webSearchModuleUrl')).toHaveValue(
      'https://search-module.test',
    )
    await expect(page.locator('#webSearchModuleStatus')).toHaveText(
      '尚未测试联网服务',
    )
  })

  test(version + ' 未配置服务地址时从工具栏选择或发送都会先打开设置', async ({
    page,
  }) => {
    let chatRequests = 0
    await page.route(api + '/chat/completions', (route) => {
      chatRequests++
      return route.fulfill({ json: textResponse('不应该发出请求') })
    })
    await open(page, url, {
      chatWebSearchMode: 'web_search_options',
    })
    await page.locator('#chatWebSearchMode').selectOption('module', {
      force: true,
    })
    await expect(page.locator('#settingsBackdrop')).toBeVisible()
    await expect(page.locator('#settings-tab-chat-policy')).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.locator('#webSearchModuleField')).toBeVisible()
    await expect(page.locator('.toast-message')).toContainText(
      '尚未配置联网服务地址',
    )
    await page.locator('#cancelSettings').click()
    await expect(page.locator('#settingsBackdrop')).toBeHidden()
    await page.locator('#messageInput').fill('查一下')
    await page.locator('#sendButton').click()
    await expect(page.locator('#settingsBackdrop')).toBeVisible()
    await expect(page.locator('#settings-tab-chat-policy')).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(page.locator('#messageInput')).toHaveValue('查一下')
    expect(chatRequests).toBe(0)
  })

  test(version + ' 关闭联网后允许空地址保存且发送不再拦截', async ({
    page,
  }) => {
    const bodies: any[] = []
    await page.route(api + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: textResponse('好的') })
    })
    await open(page, url, {
      chatWebSearch: false,
      chatWebSearchMode: 'module',
      webSearchModuleUrl: '',
    })
    await page.locator('#topbarSettings').click()
    await page.locator('#settings-tab-chat-policy').click()
    await expect(page.locator('#settingsChatWebSearch')).not.toBeChecked()
    await expect(page.locator('#webSearchModuleField')).toBeVisible()
    await page.locator('#saveSettings').click()
    await expect(page.locator('#settingsBackdrop')).toBeHidden()
    const stored = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('orbit-chat-state-v1') || '{}')
          .settings,
    )
    expect(stored.chatWebSearch).toBe(false)
    expect(stored.webSearchModuleUrl).toBe('')
    await send(page, '你好')
    await expect.poll(() => bodies.length).toBe(1)
    expect(bodies[0].web_search_options).toBeUndefined()
  })

  test(version + ' 对话请求不注入本地时间与 latest_reminder', async ({
    page,
  }) => {
    const deepseekApi = 'https://api.deepseek.com/v1'
    const bodies: any[] = []
    await page.route(deepseekApi + '/chat/completions', (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: textResponse('模型自己的回答') })
    })
    const responsesBodies: any[] = []
    await page.route(deepseekApi + '/responses', (route) => {
      responsesBodies.push(route.request().postDataJSON())
      return route.fulfill({
        json: {
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'Responses 回答' }],
            },
          ],
        },
      })
    })
    await open(page, url, {
      chatBaseUrl: deepseekApi,
      chatWebSearchMode: 'deepseek',
    })
    await send(page, '现在几号？')
    await expect(
      page.locator('.message.assistant .message-text'),
    ).toContainText('模型自己的回答')
    await waitSavedMessages(page, 2, '模型自己的回答')
    expect(bodies).toHaveLength(1)
    const serialized = JSON.stringify(bodies[0])
    expect(serialized).not.toContain('【当前本地时间】')
    expect(serialized).not.toContain('latest_reminder')
    expect(
      bodies[0].messages.some(
        (message: any) => message.role === 'latest_reminder',
      ),
    ).toBe(false)
    const system = bodies[0].messages
      .filter((message: any) => message.role === 'system')
      .map((message: any) => message.content)
      .join('\n')
    expect(system).not.toContain('当前本地时间')
    expect(bodies[0].tools).toEqual([
      { type: 'deepseek_web_search' },
      { type: 'deepseek_read_url' },
    ])

    const otherApi = 'https://search.test/v1'
    const otherBodies: any[] = []
    await page.route(otherApi + '/chat/completions', (route) => {
      otherBodies.push(route.request().postDataJSON())
      return route.fulfill({ json: textResponse('好的') })
    })
    await page.evaluate((nextApi) => {
      const raw = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      raw.settings = { ...raw.settings, chatBaseUrl: nextApi }
      localStorage.setItem('orbit-chat-state-v1', JSON.stringify(raw))
    }, otherApi)
    await page.reload()
    await page.locator('[data-view="chat"]').click()
    await send(page, '普通问题')
    await expect(
      page.locator('.message.assistant .message-text').last(),
    ).toContainText('好的')
    await waitSavedMessages(page, 4, '好的')
    expect(otherBodies).toHaveLength(1)
    const otherSerialized = JSON.stringify(otherBodies[0])
    expect(otherSerialized).not.toContain('【当前本地时间】')
    expect(otherSerialized).not.toContain('latest_reminder')

    // 关闭联网后询问时间，也不会凭空注入当前时间。
    await page.evaluate(() => {
      const raw = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      raw.settings = { ...raw.settings, chatWebSearch: false }
      localStorage.setItem('orbit-chat-state-v1', JSON.stringify(raw))
    })
    await page.reload()
    await page.locator('[data-view="chat"]').click()
    await send(page, '现在什么时间？')
    await expect(
      page.locator('.message.assistant .message-text').last(),
    ).toContainText('好的')
    await waitSavedMessages(page, 6, '好的')
    expect(otherBodies).toHaveLength(2)
    const offlineSerialized = JSON.stringify(otherBodies[1])
    expect(offlineSerialized).not.toContain('【当前本地时间】')
    expect(offlineSerialized).not.toContain('latest_reminder')
    expect(otherBodies[1].tools).toBeUndefined()

    // Responses 格式的 instructions 同样不包含本地时间。
    await page.evaluate((nextApi) => {
      const raw = JSON.parse(
        localStorage.getItem('orbit-chat-state-v1') || '{}',
      )
      raw.settings = {
        ...raw.settings,
        chatBaseUrl: nextApi,
        chatApiFormat: 'responses',
        chatWebSearch: true,
        chatWebSearchMode: 'deepseek',
      }
      localStorage.setItem('orbit-chat-state-v1', JSON.stringify(raw))
    }, deepseekApi)
    await page.reload()
    await page.locator('[data-view="chat"]').click()
    await send(page, '现在什么时间？')
    await expect(
      page.locator('.message.assistant .message-text').last(),
    ).toContainText('Responses 回答')
    expect(responsesBodies).toHaveLength(1)
    const responsesSerialized = JSON.stringify(responsesBodies[0])
    expect(responsesSerialized).not.toContain('【当前本地时间】')
    expect(responsesSerialized).not.toContain('latest_reminder')
    expect(String(responsesBodies[0].instructions || '')).not.toContain(
      '当前本地时间',
    )
  })

  test(version + ' DeepSeek 服务端工具调用结果保存并在多轮回传 signature', async ({
    page,
  }) => {
    const deepseekApi = 'https://api.deepseek.com/v1'
    const bodies: any[] = []
    const serverToolCalls = [
      {
        id: 'call_read_1',
        type: 'deepseek_read_url',
        function: {
          name: 'deepseek_read_url',
          arguments: '{"url":"https://example.com/page"}',
        },
        signature: 'encrypted-signature-123',
      },
    ]
    await page.route(deepseekApi + '/chat/completions', (route) => {
      const body = route.request().postDataJSON()
      bodies.push(body)
      if (bodies.length === 1)
        return route.fulfill({
          json: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  server_tool_calls: serverToolCalls,
                },
              },
            ],
          },
        })
      return route.fulfill({ json: textResponse('继续回答') })
    })
    await open(page, url, {
      chatBaseUrl: deepseekApi,
      chatWebSearchMode: 'deepseek',
    })
    await send(page, '打开 https://example.com/page')
    await expect(page.locator('#sendButton')).toHaveAttribute(
      'data-mode',
      'send',
    )
    await send(page, '继续')
    await expect(
      page.locator('.message.assistant .message-text').last(),
    ).toContainText('继续回答')
    expect(bodies).toHaveLength(2)
    const replayed = bodies[1].messages.find(
      (message: any) =>
        message.role === 'assistant' && message.server_tool_calls?.length,
    )
    expect(replayed).toBeTruthy()
    expect(replayed.server_tool_calls).toEqual(serverToolCalls)
    expect(replayed.server_tool_calls[0].signature).toBe(
      'encrypted-signature-123',
    )
    expect(
      bodies[1].messages.some(
        (message: any) => message.role === 'latest_reminder',
      ),
    ).toBe(false)
    expect(bodies[1].messages[bodies[1].messages.length - 1].content).toBe(
      '继续',
    )
    await page.reload()
    await page.locator('[data-view="chat"]').click()
    await send(page, '第三轮')
    await expect(
      page.locator('.message.assistant .message-text').last(),
    ).toContainText('继续回答')
    const thirdReplay = bodies[2].messages.find(
      (message: any) =>
        message.role === 'assistant' && message.server_tool_calls?.length,
    )
    expect(thirdReplay.server_tool_calls).toEqual(serverToolCalls)
  })
}
