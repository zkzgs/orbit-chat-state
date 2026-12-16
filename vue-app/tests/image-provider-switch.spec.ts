import { test, expect } from '@playwright/test'

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(
    version + ' 生图页切换协议不重新请求模型列表',
    async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem(
          'orbit-chat-state-v1',
          JSON.stringify({
            settings: {
              demoMode: false,
              imageProvider: 'openai',
              imageBaseUrl: 'https://switch.test/v1',
              imageApiKey: 'test-key',
              imageModel: 'gpt-image-2.6',
            },
          }),
        )
      })
      let modelLoads = 0
      await page.route('https://switch.test/**', (route) => {
        const request = route.request()
        if (request.url().endsWith('/models')) {
          modelLoads++
          return route.fulfill({ json: { data: [] } })
        }
        return route.fulfill({ json: {} })
      })
      await page.goto(url + '#/image')
      await expect(page.locator('#imageView')).toBeVisible()
      await page.evaluate(() => {
        const select = document.getElementById('imageProviderQuick') as HTMLSelectElement
        select.value = 'xai'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              JSON.parse(localStorage.getItem('orbit-chat-state-v1') || '{}')
                .settings?.imageProvider,
          ),
        )
        .toBe('xai')
      expect(modelLoads).toBe(0)
    },
  )
}
