const REMOTE_IMAGE_PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='

const configuredMarkdown = new WeakSet()

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )
}

function mathPlaceholder(tex, displayMode) {
  return `<span class="orbit-math" data-math-display="${displayMode ? '1' : '0'}" data-math-tex="${encodeURIComponent(tex)}"></span>`
}

function mathExtensions() {
  const blockMath = {
    name: 'orbitBlockMath',
    level: 'block',
    start(src) {
      const match = /(?:^|\n)(?:\$\$|\\\[)/.exec(src)
      return match
        ? match.index + (match[0].startsWith('\n') ? 1 : 0)
        : undefined
    },
    tokenizer(src) {
      let match = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src)
      if (!match)
        match = /^\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src)
      if (!match || !match[1].trim()) return undefined
      return {
        type: 'orbitBlockMath',
        raw: match[0],
        text: match[1].trim(),
        displayMode: true,
      }
    },
    renderer(token) {
      return mathPlaceholder(token.text, true)
    },
  }
  const inlineMath = {
    name: 'orbitInlineMath',
    level: 'inline',
    start(src) {
      const match = /(?:\\\(|\\\[|\$\$?)/.exec(src)
      return match ? match.index : undefined
    },
    tokenizer(src) {
      let match = /^\$\$((?:\\.|[^$\\`])+?)\$\$/.exec(src)
      if (match && match[1].trim())
        return {
          type: 'orbitInlineMath',
          raw: match[0],
          text: match[1].trim(),
          displayMode: true,
        }
      match = /^\\\[((?:\\.|[^\\`])+?)\\\]/.exec(src)
      if (match && match[1].trim())
        return {
          type: 'orbitInlineMath',
          raw: match[0],
          text: match[1].trim(),
          displayMode: true,
        }
      match = /^\\\(((?:\\.|[^\\`])+?)\\\)/.exec(src)
      if (match && match[1].trim())
        return {
          type: 'orbitInlineMath',
          raw: match[0],
          text: match[1].trim(),
          displayMode: false,
        }
      match = /^\$(?!\$)((?:\\.|[^$\\\n`])+?)\$(?![\d$])/.exec(src)
      if (!match) return undefined
      const tex = match[1]
      if (!tex.trim() || /^\s|\s$/.test(tex)) return undefined
      return {
        type: 'orbitInlineMath',
        raw: match[0],
        text: tex.trim(),
        displayMode: false,
      }
    },
    renderer(token) {
      return mathPlaceholder(token.text, token.displayMode)
    },
  }
  return [blockMath, inlineMath]
}

export function createMarkdownRenderer(markdown, purifier, katex) {
  const renderer = new markdown.Renderer()
  renderer.html = ({ text }) =>
    /^<br\s*\/?>$/i.test(text.trim()) ? '<br>' : escapeHtml(text)
  if (katex && !configuredMarkdown.has(markdown)) {
    configuredMarkdown.add(markdown)
    markdown.use({ extensions: mathExtensions() })
  }
  return (value, options = {}) => {
    const html = markdown.parse(String(value || ''), {
      gfm: true,
      breaks: true,
      async: false,
      renderer,
    })
    const safe = purifier.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
      FORBID_ATTR: ['style', 'id', 'name'],
      RETURN_DOM_FRAGMENT: true,
    })
    if (katex) {
      safe.querySelectorAll('.orbit-math').forEach((node) => {
        const tex = decodeURIComponent(node.getAttribute('data-math-tex') || '')
        const displayMode = node.getAttribute('data-math-display') === '1'
        const host = document.createElement('span')
        host.className = displayMode
          ? 'markdown-math markdown-math-display'
          : 'markdown-math markdown-math-inline'
        try {
          host.innerHTML = katex.renderToString(tex, {
            displayMode,
            throwOnError: false,
            strict: 'ignore',
            trust: false,
          })
        } catch {
          host.textContent = tex
        }
        node.replaceWith(host)
      })
    } else {
      safe.querySelectorAll('.orbit-math').forEach((node) => {
        const tex = decodeURIComponent(node.getAttribute('data-math-tex') || '')
        const displayMode = node.getAttribute('data-math-display') === '1'
        const host = document.createElement(displayMode ? 'span' : 'span')
        host.className = displayMode
          ? 'markdown-math markdown-math-display is-fallback'
          : 'markdown-math markdown-math-inline is-fallback'
        host.textContent = displayMode ? `$$${tex}$$` : `$${tex}$`
        node.replaceWith(host)
      })
    }
    safe.querySelectorAll('a').forEach((link) => {
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    })
    safe.querySelectorAll('img').forEach((image) => {
      image.className = 'markdown-inline-image'
      image.loading = 'lazy'
      const source = image.getAttribute('src') || ''
      if (!options.remoteImages || !/^https?:\/\//i.test(source)) return
      // 模型外链图片先占位, 由页面绑定到缓存后的 Blob 地址, 避免动态链接被重复请求。
      image.setAttribute('data-remote-url', source)
      image.setAttribute('src', REMOTE_IMAGE_PLACEHOLDER)
      image.dataset.remotePlaceholder = '1'
      image.setAttribute('draggable', 'false')
      image.setAttribute('decoding', 'async')
      const frame = document.createElement('span')
      frame.className = 'markdown-image-frame is-loading'
      frame.dataset.remoteUrl = source
      image.replaceWith(frame)
      frame.append(image)
      const status = document.createElement('span')
      status.className = 'markdown-image-status'
      status.textContent = '正在获取图片…'
      frame.append(status)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'markdown-image-refresh'
      button.title = '重新获取图片'
      button.setAttribute('aria-label', '重新获取图片')
      button.dataset.remoteUrl = source
      button.disabled = true
      button.innerHTML = '↻'
      frame.append(button)
    })
    safe.querySelectorAll('table').forEach((table) => {
      const wrap = document.createElement('div')
      wrap.className = 'markdown-table-wrap'
      table.replaceWith(wrap)
      wrap.append(table)
    })
    const container = document.createElement('div')
    container.append(safe)
    return container.innerHTML || '<p></p>'
  }
}
