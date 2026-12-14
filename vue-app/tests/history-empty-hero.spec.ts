import { test, expect } from '@playwright/test'
import { readFileSync, mkdirSync } from 'node:fs'
for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
])
  for (const [width, height] of [
    [1440, 1000],
    [390, 844],
  ])
    test(`${version} ${width}px 缺少生成记录时显示轻量空态，与筛选无结果区分`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await page.route(
        'https://cdn.jsdelivr.net/npm/selecto@1.26.2/dist/selecto.min.js',
        (r) =>
          r.fulfill({
            body: readFileSync('node_modules/selecto/dist/selecto.min.js'),
            contentType: 'application/javascript',
          }),
      )
      await page.addInitScript(() => {
        if (!localStorage.getItem('orbit-chat-state-v1'))
          localStorage.setItem(
            'orbit-chat-state-v1',
            JSON.stringify({ settings: { demoMode: true } }),
          )
      })
      await page.goto(url)
      const empty = page.locator('#imageHistory .tide-empty')
      await expect(empty).toBeVisible()
      await expect(empty).toContainText('还没有生成记录')
      await expect(empty.locator('img')).toHaveCount(0)
      mkdirSync('.cache/screens', { recursive: true })
      await page.screenshot({
        path: `.cache/screens/image-empty-${version}-${width}.png`,
        animations: 'disabled',
        fullPage: true,
      })
      if (width === 390) {
        await page.locator('#imagePrompt').fill('保留草稿')
        await page.getByRole('button', { name: '查看记录' }).click()
        await expect(empty).toBeInViewport()
        await page.screenshot({
          path: `.cache/screens/image-empty-${version}-${width}-history.png`,
          animations: 'disabled',
        })
        await page.getByRole('button', { name: '返回创作' }).click()
        await expect(page.locator('#imagePrompt')).toBeInViewport()
        await expect(page.locator('#imagePrompt')).toHaveValue('保留草稿')
        await page.getByRole('button', { name: '查看记录' }).click()
      }
      await page.locator('#historySearch').fill('没有匹配项')
      await expect(empty).toBeHidden()
      await expect(page.locator('#imageHistory .history-empty')).toContainText(
        '没有匹配的生成记录',
      )
      await page.locator('#historySearch').clear()
      await expect(empty).toBeVisible()
      await page.locator('[data-history-library="favorites"]').click()
      await expect(empty).toHaveCount(0)
      await page.locator('.favorite-folder-card').first().click()
      await expect(empty).toHaveCount(0)
      await page.locator('[data-history-library="history"]').click()
      await page.locator('#imagePrompt').fill('第一张图片')
      await page.locator('#generateImage').click()
      await expect(page.locator('#imageHistory .history-empty')).toBeHidden()
      await expect(page.locator('#imageHistory .history-item')).toHaveCount(1)
      await expect(page.locator('#imageHistory .history-empty')).toBeHidden()
    })
