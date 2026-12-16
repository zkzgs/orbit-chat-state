import { test, expect } from '@playwright/test'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGOQAAAAASUVORK5CYII=',
  'base64',
)

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(
    version + ' 开启返回 Base64 时 OpenAI 兼容请求附加 response_format',
    async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript(() => {
        localStorage.setItem(
          'orbit-chat-state-v1',
          JSON.stringify({
            settings: {
              demoMode: false,
              imageBaseUrl: 'https://b64.test/v1',
              imageApiKey: 'test-key',
              imageModel: 'gpt-image-2.6',
            },
          }),
        )
      })
      const bodies: Record<string, unknown>[] = []
      await page.route('https://b64.test/**', (route) => {
        const request = route.request()
        if (request.method() === 'OPTIONS')
          return route.fulfill({
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-headers': '*',
            },
          })
        if (request.url().endsWith('/models'))
          return route.fulfill({ json: { data: [] } })
        expect(request.url()).toBe('https://b64.test/v1/images/generations')
        bodies.push(request.postDataJSON())
        return route.fulfill({
          json: { data: [{ b64_json: png.toString('base64') }] },
        })
      })
      await page.goto(url + '#/image')
      await expect(page.locator('#imageView')).toBeVisible()
      await page.locator('#topbarSettings').click()
      await page.locator('#settings-tab-image').click()
      await expect(page.locator('#imageReturnBase64')).toBeChecked()
      await page.locator('#cancelSettings').click()
      await page.locator('#imagePrompt').fill('生成一只猫')
      await page.locator('#generateImage').click()
      await expect(page.locator('.history-item.success')).toHaveCount(1)
      expect(bodies).toHaveLength(1)
      expect(bodies[0].response_format).toBe('b64_json')
      expect(errors).toEqual([])
    },
  )
}
