import { test, expect } from '@playwright/test'

const CHROME =
  process.env.ORBIT_TEST_BROWSER ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

// 模型与协议必须同行：两个 quick-setting 的顶边一致, 模型输入不铺满。
for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(version + ' 生图页模型与协议同一行', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(url + '#/image')
    await expect(page.locator('#imageView')).toBeVisible()
    await page.locator('#imagePrompt').waitFor()
    const info = await page.evaluate(() => {
      const wrap = document.querySelector('.image-model-quick') as HTMLElement
      const kids = [...wrap.children] as HTMLElement[]
      const model = document.getElementById('imageModelQuick')!.getBoundingClientRect()
      const protocol = wrap
        .querySelector('.custom-select-trigger')!
        .getBoundingClientRect()
      return {
        sameRow:
          Math.abs(kids[0].getBoundingClientRect().top - kids[1].getBoundingClientRect().top) < 2,
        modelWidth: Math.round(model.width),
        protocolWidth: Math.round(protocol.width),
      }
    })
    expect(info.sameRow).toBe(true)
    expect(info.modelWidth).toBeGreaterThan(120)
    expect(info.modelWidth).toBeLessThan(240)
    expect(info.protocolWidth).toBeGreaterThan(100)
  })
}

// 视频取文件地址 `/videos/{id}/content` 必须带鉴权, 普通图片地址不带。
test('HTML 视频取文件地址携带鉴权并对普通图片保持直连', async ({ page }) => {
  const seen: { url: string; authorization: string | null; resourceType: string }[] = []
  await page.route('https://video.test/**', async (route, request) => {
    seen.push({
      url: request.url(),
      authorization: request.headers()['authorization'] || null,
      resourceType: request.resourceType(),
    })
    await route.fulfill({
      status: 200,
      body: 'OK',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.route('https://plain.test/**', async (route, request) => {
    seen.push({
      url: request.url(),
      authorization: request.headers()['authorization'] || null,
      resourceType: request.resourceType(),
    })
    await route.fulfill({
      status: 200,
      body: 'IMG',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.goto('/index.html#/image')
  await expect(page.locator('#imageView')).toBeVisible()
  const result = await page.evaluate(async () => {
    // 单 HTML 版的 state / resourceFetch / imageStorage 是全局词法绑定, 用间接 eval 取用。
    const globals = (0, eval)(
      '({ state, resourceFetch, imageStorage })',
    ) as {
      state: { settings: Record<string, unknown> }
      resourceFetch: (s: string, o?: RequestInit) => Promise<Response>
      imageStorage: { bindImage: (el: Element, v: string, t?: boolean) => void }
    }
    globals.state.settings.imageApiKey = 'sk-test'
    globals.state.settings.proxyEnabled = false
    await globals.resourceFetch('https://video.test/v1/videos/abc/content')
    await globals.resourceFetch('https://plain.test/a.png')
    // 已有 Authorization 不被覆盖。
    await globals.resourceFetch('https://video.test/v1/videos/xyz/content', {
      headers: { Authorization: 'Bearer custom' },
    })
    // 直接绑定到 <video> 的旧记录也应走鉴权拉取。
    const video = document.createElement('video')
    document.body.appendChild(video)
    globals.imageStorage.bindImage(video, 'https://video.test/v1/videos/job/content', true)
    await new Promise((r) => setTimeout(r, 400))
    return { videoSrc: video.src }
  })
  expect(result.videoSrc).toMatch(/^blob:/)
  expect(seen).toEqual([
    { url: 'https://video.test/v1/videos/abc/content', authorization: 'Bearer sk-test', resourceType: 'fetch' },
    { url: 'https://plain.test/a.png', authorization: null, resourceType: 'fetch' },
    { url: 'https://video.test/v1/videos/xyz/content', authorization: 'Bearer custom', resourceType: 'fetch' },
    { url: 'https://video.test/v1/videos/job/content', authorization: 'Bearer sk-test', resourceType: 'fetch' },
  ])
})
