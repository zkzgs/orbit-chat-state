import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function freePort() {
  return new Promise<number>((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function listen(handler: http.RequestListener) {
  return new Promise<http.Server>((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function portOf(server: http.Server) {
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

function startNode(script: string, env: Record<string, string>, ready: string) {
  const child = spawn(process.execPath, [path.join(repoRoot, script)], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const started = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(script + ' did not start:\n' + output)),
      5000,
    )
    const onData = (chunk: Buffer) => {
      output += String(chunk)
      if (output.includes(ready)) {
        clearTimeout(timer)
        resolve()
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(script + ' exited ' + code + ':\n' + output))
    })
  })
  return { child, started, output: () => output }
}

function json(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

const toolCall = (
  id: string,
  name: string,
  args: Record<string, unknown>,
) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
    },
  ],
})

test('HTML 与 Vue 在开启代理时联网模块直连, 对话经真实代理转发', async ({
  page,
}) => {
  const articleRequests: string[] = []
  const articleServer = await listen((req, res) => {
    articleRequests.push(req.url || '')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (req.url === '/article')
      res.end(
        '<html><head><title>联调页面标题</title></head><body><p>这是联调正文</p></body></html>',
      )
    else res.end('<html><body><p>搜索结果页</p></body></html>')
  })
  const articlePort = portOf(articleServer)
  const articleUrl = `http://127.0.0.1:${articlePort}/article`
  const searchResultUrl = `http://127.0.0.1:${articlePort}/result`

  const providerRequests: string[] = []
  const providerServer = await listen((req, res) => {
    providerRequests.push(req.url || '')
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' })
    res.end(
      `<?xml version="1.0"?><rss><channel><item><title>联调搜索结果</title><link>${searchResultUrl}</link><description>联调摘要</description></item></channel></rss>`,
    )
  })
  const providerPort = portOf(providerServer)

  const chatRequests: any[] = []
  const chatServer = await listen((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      json(res, 404, { error: { message: 'not found' } })
      return
    }
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const body = JSON.parse(raw)
      chatRequests.push(body)
      const index = chatRequests.length - 1
      if (index === 0) {
        json(res, 200, toolCall('call_search_1', 'web_search', { query: '最新消息' }))
      } else if (index === 1) {
        json(res, 200, toolCall('call_read_1', 'read_url', { url: articleUrl }))
      } else {
        json(res, 200, {
          choices: [
            {
              message: {
                role: 'assistant',
                content: '联调完成：网页正文是「这是联调正文」。',
              },
            },
          ],
        })
      }
    })
  })
  const chatPort = portOf(chatServer)

  const files: Record<string, string> = {
    '/index.html': path.join(repoRoot, 'index.html'),
    '/vue-app/dist/index.html': path.join(repoRoot, 'vue-app/dist/index.html'),
  }
  const webServer = await listen((req, res) => {
    const file = files[(req.url || '').split('?')[0]]
    if (!file) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(readFileSync(file))
  })
  const webPort = portOf(webServer)

  const searchPort = await freePort()
  const proxyPort = await freePort()
  const search = startNode(
    'web-search-server.js',
    {
      ORBIT_SEARCH_PORT: String(searchPort),
      ORBIT_SEARCH_PROVIDER: 'bing',
      ORBIT_BING_URL: `http://127.0.0.1:${providerPort}/search`,
      ORBIT_READ_ALLOW_PRIVATE: '1',
    },
    'Orbit Web Search',
  )
  const proxy = startNode(
    'proxy-server.js',
    { ORBIT_PROXY_PORT: String(proxyPort), ORBIT_PUBLIC_MODE: '' },
    'Orbit API Proxy',
  )
  const children: ChildProcess[] = [search.child, proxy.child]
  try {
    await Promise.all([search.started, proxy.started])
    for (const [version, pageUrl] of [
      ['HTML', '/index.html'],
      ['Vue', '/vue-app/dist/index.html'],
    ] as const) {
      chatRequests.length = 0
      providerRequests.length = 0
      articleRequests.length = 0
      await page.goto(`http://127.0.0.1:${webPort}${pageUrl}`)
      await page.evaluate(
        ({ chatPort, proxyPort, searchPort }) => {
          localStorage.setItem(
            'orbit-chat-state-v1',
            JSON.stringify({
              settings: {
                demoMode: false,
                chatBaseUrl: `http://127.0.0.1:${chatPort}/v1`,
                chatApiKey: 'test',
                chatModel: 'integration-model',
                chatStream: false,
                chatWebSearch: true,
                chatWebSearchMode: 'module',
                webSearchModuleUrl: `http://127.0.0.1:${searchPort}`,
                chatImageTools: false,
                proxyEnabled: true,
                proxyUrl: `http://127.0.0.1:${proxyPort}`,
              },
              activeConversationId: 'a',
              conversations: [
                { id: 'a', title: '联调', createdAt: 1, messages: [] },
              ],
            }),
          )
        },
        { chatPort, proxyPort, searchPort },
      )
      await page.reload()
      await page.locator('[data-view="chat"]').click()
      await expect(page.locator('#messageInput')).toBeVisible()

      // 设置页测试连接：代理已开启，但仍应直连模块。
      await page.locator('#topbarSettings').click()
      await page.locator('#settings-tab-chat-policy').click()
      await expect(page.locator('#webSearchModuleUrl')).toBeVisible()
      await page.locator('#testWebSearchModule').click()
      await expect(page.locator('#webSearchModuleStatus')).toHaveText(
        '连接成功，搜索源 bing',
      )
      await page.locator('#closeSettings').click()

      await page.locator('#messageInput').fill('查一下最新消息')
      await page.locator('#sendButton').click()
      await expect(
        page.locator('.message.assistant .message-text'),
      ).toContainText('联调完成', { timeout: 15000 })
      await expect(page.locator('#sendButton')).toHaveAttribute(
        'data-mode',
        'send',
      )
      await expect(
        page.locator('.message.assistant .message-sources a'),
      ).toHaveText(['联调搜索结果', '联调页面标题'])

      expect(providerRequests.some((url) => url.startsWith('/search'))).toBe(true)
      expect(articleRequests).toContain('/article')
      expect(chatRequests).toHaveLength(3)
      const finalMessages = chatRequests[2].messages
      const toolContents = finalMessages
        .filter((message: any) => message.role === 'tool')
        .map((message: any) => message.content)
        .join('\n')
      expect(toolContents).toContain('联调摘要')
      expect(toolContents).toContain('这是联调正文')

      await expect
        .poll(() => proxy.output())
        .toContain('/v1/chat/completions -> 200')
      expect(
        (proxy.output().match(/\/v1\/chat\/completions -> 200/g) || [])
          .length,
      ).toBeGreaterThanOrEqual(3)
      expect(proxy.output()).not.toContain(`:${searchPort}`)
      expect(proxy.output()).not.toContain(`:${articlePort}`)
      expect(version).toBeTruthy()
    }
  } finally {
    for (const child of children) child.kill()
    for (const server of [
      articleServer,
      providerServer,
      chatServer,
      webServer,
    ])
      server.close()
  }
})
