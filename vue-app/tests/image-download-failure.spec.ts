import { test, expect } from '@playwright/test'

// 上游返回图片 URL, 但该地址不允许跨域或暂时下载失败时, 生成仍应成功并保留原 URL,
// 不能因为转存失败把整次生成判为失败。
for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(version + ' 图片地址下载失败仍保留 URL', async ({ page }) => {
    const remote = 'https://cdn.dlfail.test/missing.png'
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: {
            demoMode: false,
            imageBaseUrl: 'https://dlfail.test/v1',
            imageApiKey: 'test-key',
            imageModel: 'gpt-image-2.6',
            imagePreventPromptRewrite: false,
          },
        }),
      )
    })
    await page.route('https://dlfail.test/**', (route) => {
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
      return route.fulfill({ json: { data: [{ url: remote }] } })
    })
    await page.route('https://cdn.dlfail.test/**', (route) =>
      route.fulfill({ status: 404, body: 'not found' }),
    )
    await page.goto(url)
    await page.locator('#imagePrompt').fill('生成一只猫')
    await page.locator('#generateImage').click()
    await expect(page.locator('.history-item.success')).toHaveCount(1, {
      timeout: 15000,
    })
    await page.locator('.history-image-button').first().click()
    await expect(page.locator('#lightboxImage')).toHaveAttribute('src', remote)
    await page.locator('#closeLightbox').click()
    await page.reload()
    await expect(page.locator('.history-item.success')).toHaveCount(1, {
      timeout: 15000,
    })
    await page.locator('.history-image-button').first().click()
    await expect(page.locator('#lightboxImage')).toHaveAttribute('src', remote)
    expect(errors).toEqual([])
  })
}