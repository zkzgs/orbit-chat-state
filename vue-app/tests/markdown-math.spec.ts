import { test, expect } from '@playwright/test'

const sample = [
  '先算一下单价，你花 $10 \\div 8 = 1.25\\text{元/个}$ 买 8 个牛肉包：',
  '',
  '- 牛肉包单价：$10 \\div 8 = 1.25\\text{元/个}$',
  '- 已拿到的 6 个牛肉包价值：$6 \\times 1.25 = 7.5\\text{元}$（还差 **2.5 元** 才回本）',
  '',
  '$$\\frac{10 - 6 \\times 1.25}{2.5} = 1$$',
  '',
  '|实际到手包子|鲜肉包价值|总价值|盈亏结果|',
  '|---|---|---|---|',
  '|6 牛肉 + 3 鲜肉（共 9 个）<br>补齐差的 2 个再多送 1 个|$3 \\times 0.875 = 2.625\\text{元}$|10.125 元|赚了 0.125 元|',
  '|6 牛肉 + 2 鲜肉（共 8 个）<br/>1 个换 1 个凑齐 8 个|$2 \\times 0.875 = 1.75\\text{元}$|9.25 元|亏了 0.75 元|',
  '',
  '价格 $5 和 $6 不应被当成公式，转义的 \\$7 也不应渲染；`$x + y$` 在代码里保持原样。',
  '',
  '```tex',
  '$a^2 + b^2 = c^2$',
  '```',
  '',
  '<img src=x onerror="window.hacked=1">',
].join('\n')

for (const [version, url] of [
  ['HTML', '/index.html'],
  ['Vue', '/vue-app/dist/index.html'],
]) {
  test(`${version} Markdown 公式、表格换行与安全转义`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 })
    await page.addInitScript((content) => {
      if (!localStorage.getItem('orbit-chat-state-v1'))
        localStorage.setItem(
          'orbit-chat-state-v1',
          JSON.stringify({
            settings: { demoMode: true, theme: 'dark' },
            activeConversationId: 'math',
            conversations: [
              {
                id: 'math',
                title: '公式测试',
                createdAt: 1,
                messages: [
                  { id: 'u', role: 'user', content: '算一下', imageIds: [], createdAt: 1 },
                  { id: 'a', role: 'assistant', content, imageIds: [], createdAt: 2 },
                ],
              },
            ],
          }),
        )
    }, sample)
    await page.goto(url + '#/chat?c=math')
    const message = page.locator('.message.assistant .message-text')
    await expect(message).toBeVisible()
    await expect(message.locator('.katex')).toHaveCount(6)
    await expect(message.locator('.katex-display')).toHaveCount(1)
    await expect(message.locator('table td br')).toHaveCount(2)
    await expect(message.locator('table td').first()).toContainText('6 牛肉 + 3 鲜肉（共 9 个）')
    expect(await message.locator('table').innerText()).not.toContain('<br>')
    expect(await message.innerText()).toContain('价格 $5 和 $6 不应被当成公式')
    expect(await message.innerText()).toContain('转义的 $7 也不应渲染')
    await expect(message.locator('pre code')).toContainText('$a^2 + b^2 = c^2$')
    await expect(message).toContainText('<img src=x onerror=')
    expect(await page.evaluate(() => (window as any).hacked)).toBeUndefined()
    expect(await message.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(
      await page.evaluate(async () => {
        await document.fonts.load('16px KaTeX_Main')
        return document.fonts.check('16px KaTeX_Main')
      }),
    ).toBe(true)
    await page.screenshot({ path: `.cache/screens/markdown-math-${version}.png`, fullPage: false })
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    expect(await message.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  })
}
