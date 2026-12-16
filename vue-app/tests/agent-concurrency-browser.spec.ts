import { test, expect, type Page } from '@playwright/test'

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGOQAAAAASUVORK5CYII='

async function open(page: Page, url: string) {
  await page.goto(url + '#/image')
  await page.evaluate(() => {
    localStorage.setItem(
      'orbit-chat-state-v1',
      JSON.stringify({
        settings: {
          demoMode: false,
          imageBaseUrl: 'https://agent.test/v1',
          imageApiKey: 'image-key',
          imageModel: 'test-image',
          chatBaseUrl: 'https://agent.test/v1',
          chatApiKey: 'chat-key',
          chatModel: 'test-chat',
          chatImageTools: true,
          chatSendReasoning: true,
        },
      }),
    )
  })
  await page.reload()
  await expect(page.locator('#imageView')).toBeVisible()
}

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(version + ' 同一轮的多张生图并发提交', async ({ page }) => {
    let active = 0
    let maxActive = 0
    await page.route('https://agent.test/**', async (route) => {
      const request = route.request()
      const target = request.url()
      if (request.method() === 'GET') {
        await route.fulfill({
          json: { data: [{ id: 'test-image' }] },
        })
        return
      }
      if (target.includes('/images/')) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 400))
        active--
        await route.fulfill({ json: { data: [{ b64_json: png }] } })
        return
      }
      const body = request.postDataJSON()
      const last = body.messages.at(-1)
      const hasTool = body.messages.some(
        (item: any) => item?.role === 'tool',
      )
      if (!hasTool)
        await route.fulfill({
          json: {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call-a',
                      type: 'function',
                      function: {
                        name: 'generate_image',
                        arguments: JSON.stringify({
                          prompt: '画一只白猫',
                          reference_image_ids: [],
                        }),
                      },
                    },
                    {
                      id: 'call-b',
                      type: 'function',
                      function: {
                        name: 'generate_image',
                        arguments: JSON.stringify({
                          prompt: '画一只黑猫',
                          reference_image_ids: [],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        })
      else
        await route.fulfill({
          json: { choices: [{ message: { content: '两张都画好了' } }] },
        })
    })
    await open(page, url)
    await page.locator('[data-view="chat"]').click()
    await page.locator('#messageInput').fill('帮我画一只白猫和一只黑猫')
    await page.locator('#sendButton').click()
    await expect(page.locator('.message.assistant').last()).toContainText(
      '两张都画好了',
    )
    await expect(
      page.locator('.message.assistant .message-image'),
    ).toHaveCount(2)
    expect(maxActive).toBe(2)
    await expect(
      page.locator('.message.assistant .agent-activity-spinner'),
    ).toHaveCount(0)
  })
}