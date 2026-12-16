import { readFile } from 'node:fs/promises'

// 把 KaTeX 样式与 woff2 字体内联为单个 CSS 文本，保证单 HTML 与 Vue 离线可用。
export async function readKatexCss() {
  const dist = new URL('../node_modules/katex/dist/', import.meta.url)
  let css = await readFile(new URL('katex.min.css', dist), 'utf8')
  const fonts = new Map()
  const fontPattern = /src:([^;}]+)/g
  const matches = [...css.matchAll(fontPattern)]
  for (const match of matches) {
    const woff2 = /url\(fonts\/([^)]+\.woff2)\)/.exec(match[1])
    if (!woff2) continue
    const file = woff2[1]
    if (!fonts.has(file)) {
      const data = await readFile(new URL(`fonts/${file}`, dist))
      fonts.set(file, data.toString('base64'))
    }
    const replacement = `src:url(data:font/woff2;base64,${fonts.get(file)}) format("woff2")`
    css = css.replace(match[0], replacement)
  }
  return css
}
