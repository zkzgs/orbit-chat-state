import { test, expect, type Page } from '@playwright/test'

async function openApp(page: Page, url: string) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('orbit-chat-state-v1'))
      localStorage.setItem(
        'orbit-chat-state-v1',
        JSON.stringify({
          settings: { demoMode: true },
          contextMode: 'client',
          conversations: [
            {
              id: 'details-viewer-stack',
              title: '新对话',
              createdAt: 1,
              messages: [],
            },
          ],
          activeConversationId: 'details-viewer-stack',
        }),
      )
  })
  await page.goto(url)
  await page.locator('[data-view="image"]').click()
  await expect(page.locator('#imageView')).toBeVisible()
  await page.locator('#imagePrompt').fill('详情与预览层级')
  await page.locator('#generateImage').click()
  await expect(page.locator('.history-item')).toHaveCount(1, {
    timeout: 30_000,
  })
  await page.locator('.history-image-button').click()
  await expect(page.locator('#imageLightbox')).toBeVisible()
}

function inlineScale(page: Page) {
  return page.locator('#viewerImage').evaluate((element) => {
    const value = element.style.transform
    const matrix = new DOMMatrixReadOnly(
      !value || value === 'none' ? undefined : value,
    )
    return [matrix.a, matrix.d, matrix.e, matrix.f]
  })
}

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(`${version} 关闭预览后重新打开从 100% 开始, 不保留上次缩放`, async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await openApp(page, url)
    await page.locator('#lightboxImage').click()
    await expect(page.locator('#chatImageViewer')).toBeVisible()
    await expect.poll(() => inlineScale(page)).toEqual([1, 1, 0, 0])

    const box = (await page.locator('#viewerImage').boundingBox())!
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(center.x, center.y)
    for (let index = 0; index < 12; index++) await page.mouse.wheel(0, -120)
    await expect(page.locator('#viewerMeta')).not.toContainText('缩放 100%')

    await page.keyboard.press('Escape')
    await expect(page.locator('#chatImageViewer')).toBeHidden()
    // 复用的 <img> 上不能留下上一次的 transform, 否则重新打开、
    // 图片还没加载完时会先显示成一个放大的空白层。
    await expect.poll(() => inlineScale(page)).toEqual([1, 1, 0, 0])

    await page.locator('#lightboxImage').click()
    await expect(page.locator('#chatImageViewer')).toBeVisible()
    expect(await inlineScale(page)).toEqual([1, 1, 0, 0])
    await expect(page.locator('#viewerMeta')).toContainText('缩放 100%')
    expect(errors).toEqual([])
  })

  test(`${version} 打开图片详情会先收起全屏预览`, async ({ page }) => {
    await openApp(page, url)
    await page.locator('#lightboxImage').click()
    await expect(page.locator('#chatImageViewer')).toBeVisible()

    // 预览打开时再次触发历史卡片 (脚本/键盘路径), 详情不能被预览压在下面。
    await page.evaluate(() =>
      document.querySelector<HTMLElement>('.history-image-button')!.click(),
    )
    await expect(page.locator('#chatImageViewer')).toBeHidden()
    await expect(page.locator('#imageLightbox')).toBeVisible()
    await expect(page.locator('#lightboxImage')).toBeVisible()
  })
}
