// Orbit Web Search - Cloudflare Worker 版本 (独立文件, 不影响 web-search-server.js)
// 部署后前端「联网服务地址」填: https://<你的worker>.workers.dev/<SEARCH_KEY>
// 请求路径: /<SEARCH_KEY>/websearch/health、/<SEARCH_KEY>/websearch/search (POST JSON {q,count} 或 GET ?q=)
// 以及 /<SEARCH_KEY>/websearch/read (POST JSON {url}) 读取网页正文；同时兼容不带 websearch 的旧路径
// 密钥通过 Worker Secret 环境变量 SEARCH_KEY 配置, 不写死在代码里
// 搜索源通过环境变量选择: SO_URL / SEARXNG_URL / TAVILY_API_KEY, 默认 360 搜索（失败时回退 Bing RSS）

const maxQueryLength = 500;
const maxCount = 10;
const defaultCount = 5;
const timeoutMs = 15000;
const readTimeoutMs = 15000;
const maxReadBytes = 1024 * 1024;
const maxContentChars = 16000;
const userAgent = 'Mozilla/5.0 (compatible; OrbitWebSearch/1.0)';
const searchPageUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function timingSafeEqual(a, b) {
  const encoder = new TextEncoder();
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i % (x.length || 1)] || 0) ^ (y[i % (y.length || 1)] || 0);
  return diff === 0 && x.length > 0;
}

function corsHeaders(request, headers = new Headers()) {
  headers.set('Access-Control-Allow-Origin', request.headers.get('origin') || '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', request.headers.get('access-control-request-headers') || 'Content-Type');
  headers.set('Access-Control-Expose-Headers', '*');
  headers.set('Access-Control-Max-Age', '86400');
  headers.set('Vary', 'Origin');
  return headers;
}

function json(request, status, payload) {
  const headers = corsHeaders(request);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(payload), { status, headers });
}

const notFound = () => new Response('Not Found', { status: 404 });

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function cleanText(value) {
  return decodeEntities(
    String(value || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeResults(items, count) {
  const results = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const url = String(item?.url || '').trim();
    if (!url || seen.has(url)) continue;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;
    } catch {
      continue;
    }
    seen.add(url);
    const title = cleanText(item?.title) || url;
    const snippet = cleanText(item?.snippet || item?.content || '');
    results.push({ title: title.slice(0, 200), url: url.slice(0, 2048), snippet: snippet.slice(0, 400) });
    if (results.length >= count) break;
  }
  return results;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      redirect: 'follow',
      headers: { 'User-Agent': userAgent, ...(options.headers || {}) },
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeout = new Error('联网搜索超时');
      timeout.name = 'TimeoutError';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function parseBingRss(xml) {
  const items = [];
  for (const match of String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const pick = (tag) => {
      const found = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return found ? found[1] : '';
    };
    const title = cleanText(pick('title'));
    const url = cleanText(pick('link'));
    const snippet = cleanText(pick('description'));
    if (title && url) items.push({ title, url, snippet });
  }
  return items;
}

function parseSoResults(html) {
  const source = String(html || '');
  const starts = [];
  const blockRe = /<li[^>]*class="[^"]*\bres-list\b[^"]*"[^>]*>/gi;
  let match;
  while ((match = blockRe.exec(source))) starts.push({ index: match.index, end: blockRe.lastIndex });
  const items = [];
  for (let i = 0; i < starts.length; i++) {
    const block = source.slice(starts[i].end, starts[i + 1]?.index ?? source.length);
    const heading = block.match(/<h3[^>]*class="[^"]*\bres-title\b[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    if (!heading) continue;
    const anchor = heading[1].match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const mdurl = anchor[1].match(/\bdata-mdurl="([^"]*)"/i);
    const href = anchor[1].match(/\bhref="([^"]*)"/i);
    const url = cleanText(mdurl?.[1] || href?.[1] || '');
    if (!/^https?:\/\//i.test(url)) continue;
    const inline = (value) => cleanText(String(value || '').replace(/<[^>]*>/g, ''));
    const title = inline(anchor[2]);
    if (!title) continue;
    const summary = block.match(/\bdata-result-summary\b[^>]*>([\s\S]*?)<\/span>/i)
      || block.match(/<p[^>]*class="[^"]*\bres-desc\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    items.push({ title, url, snippet: summary ? inline(summary[1]) : '' });
  }
  return items;
}

async function searchSo(query, count, env) {
  const url = new URL(env.SO_URL || 'https://www.so.com/s');
  url.searchParams.set('q', query);
  const response = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': searchPageUserAgent,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
  });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  return parseSoResults(await response.text());
}

async function searchBing(query, count, env) {
  const url = new URL(env.BING_URL || 'https://www.bing.com/search');
  url.searchParams.set('format', 'rss');
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(count));
  const response = await fetchWithTimeout(url, {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
  });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  return parseBingRss(await response.text());
}

async function searchSearxng(query, count, env) {
  const base = String(env.SEARXNG_URL || '').trim();
  if (!base) throw new Error('未配置 SEARXNG_URL');
  const url = new URL(`${base.replace(/\/+$/, '')}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('count', String(count));
  const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.results)) throw new Error('搜索服务返回格式不正确');
  return payload.results.map((item) => ({ title: item?.title, url: item?.url, snippet: item?.content || item?.snippet || '' }));
}

async function searchTavily(query, count, env) {
  const key = String(env.TAVILY_API_KEY || '').trim();
  if (!key) throw new Error('未配置 TAVILY_API_KEY');
  const response = await fetchWithTimeout(env.TAVILY_URL || 'https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: count, search_depth: 'basic' }),
  });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.results)) throw new Error('搜索服务返回格式不正确');
  return payload.results.map((item) => ({ title: item?.title, url: item?.url, snippet: item?.content || item?.snippet || '' }));
}

function resolveProvider(env) {
  const explicit = String(env.SEARCH_PROVIDER || '').trim().toLowerCase();
  if (explicit) return ['so', 'bing', 'searxng', 'tavily'].includes(explicit) ? explicit : 'so';
  if (env.SEARXNG_URL) return 'searxng';
  if (env.TAVILY_API_KEY) return 'tavily';
  return 'so';
}

async function searchWeb(query, count, env, provider) {
  if (provider === 'searxng') return { results: normalizeResults(await searchSearxng(query, count, env), count), provider };
  if (provider === 'tavily') return { results: normalizeResults(await searchTavily(query, count, env), count), provider };
  if (provider === 'bing') return { results: normalizeResults(await searchBing(query, count, env), count), provider };
  let soError;
  try {
    const results = normalizeResults(await searchSo(query, count, env), count);
    if (results.length) return { results, provider: 'so' };
  } catch (error) {
    soError = error;
  }
  try {
    return { results: normalizeResults(await searchBing(query, count, env), count), provider: 'bing' };
  } catch (error) {
    throw soError || error;
  }
}

function parseQuery(value, countValue) {
  const query = typeof value === 'string' ? value.trim() : '';
  if (!query) throw new Error('缺少搜索关键词');
  if (query.length > maxQueryLength) throw new Error(`搜索关键词不能超过 ${maxQueryLength} 个字符`);
  const count = Number.isInteger(Number(countValue)) && Number(countValue) > 0 ? Math.min(Number(countValue), maxCount) : defaultCount;
  return { query, count };
}


function isPrivateHost(hostname) {
  const value = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!value) return true;
  if (
    value === 'localhost'
    || value.endsWith('.localhost')
    || value.endsWith('.local')
    || value.endsWith('.internal')
    || value.endsWith('.home.arpa')
  ) return true;
  if (value === '::' || value === '::1') return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(value) || /^fe[89ab][0-9a-f]?:/.test(value) || /^ff[0-9a-f]{2}:/.test(value)) return true;
  const mapped = value.match(/^::ffff:(.+)$/);
  if (mapped) return isPrivateHost(mapped[1]);
  const parts = value.split('.');
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part))) {
    const octets = parts.map(Number);
    if (octets.some((part) => part > 255)) return true;
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51)
      || (a === 203 && b === 0 && octets[2] === 113);
  }
  return false;
}

function isIpLiteral(hostname) {
  const value = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.includes(':');
}

function parseReadableUrl(rawUrl, env) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const error = new Error('网页链接无效'); error.status = 400; throw error;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const error = new Error('只支持读取 HTTP 或 HTTPS 链接'); error.status = 400; throw error;
  }
  if (parsed.username || parsed.password) {
    const error = new Error('网页链接不能包含登录信息'); error.status = 400; throw error;
  }
  if (env.ALLOW_PRIVATE_READ !== '1' && isPrivateHost(parsed.hostname)) {
    const error = new Error('不允许读取本机或内网地址'); error.status = 400; throw error;
  }
  return parsed;
}

async function assertPublicHost(hostname, env, signal) {
  const value = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (isIpLiteral(value)) return;
  const base = env.READ_DNS_ENDPOINT || 'https://cloudflare-dns.com/dns-query';
  const addresses = [];
  for (const type of ['A', 'AAAA']) {
    const url = new URL(base);
    url.searchParams.set('name', value);
    url.searchParams.set('type', type);
    let response;
    try {
      response = await fetch(url.href, {
        headers: { accept: 'application/dns-json' },
        signal,
      });
    } catch {
      if (signal?.aborted) {
        const error = new Error('读取网页超时'); error.status = 504; throw error;
      }
      const error = new Error('无法解析网页域名'); error.status = 502; throw error;
    }
    if (!response.ok) {
      const error = new Error('无法解析网页域名'); error.status = 502; throw error;
    }
    let payload;
    try { payload = await response.json(); } catch {
      const error = new Error('无法解析网页域名'); error.status = 502; throw error;
    }
    for (const answer of payload?.Answer || []) {
      if (answer?.type !== 1 && answer?.type !== 28) continue;
      const address = String(answer.data || '').trim();
      if (!address) continue;
      if (isPrivateHost(address)) {
        const error = new Error('不允许读取本机或内网地址'); error.status = 400; throw error;
      }
      addresses.push(address);
    }
  }
  if (!addresses.length) {
    const error = new Error('无法解析网页域名'); error.status = 502; throw error;
  }
}

async function checkReadableUrl(rawUrl, env, signal) {
  const parsed = parseReadableUrl(rawUrl, env);
  if (env.ALLOW_PRIVATE_READ !== '1') await assertPublicHost(parsed.hostname, env, signal);
  return parsed;
}

function parseReadUrl(value, env) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) { const error = new Error('缺少网页链接'); error.status = 400; throw error; }
  if (raw.length > 2048) { const error = new Error('网页链接过长'); error.status = 400; throw error; }
  return parseReadableUrl(raw, env).href;
}

function extractReadablePage(html, contentType) {
  const raw = String(html || '');
  const looksHtml = /html|xml/i.test(contentType || '') || /<(html|body|div|p|article|main|h1)\b/i.test(raw.slice(0, 4000));
  if (!looksHtml) {
    const text = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { title: '', content: text };
  }
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanText(titleMatch ? titleMatch[1] : '');
  let body = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|head)\b[\s\S]*?<\/\1>/gi, ' ');
  body = body.replace(/<(br|\/(p|div|li|h[1-6]|tr|section|article|header|footer|nav|blockquote|pre))\b[^>]*>/gi, '\n');
  body = body.replace(/<[^>]+>/g, ' ');
  const content = decodeEntities(body)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, content };
}

async function readResponseBody(response) {
  if (!response.body) {
    const text = await response.text();
    return { text: text.slice(0, maxReadBytes), truncated: text.length > maxReadBytes };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxReadBytes) {
        chunks.push(value.subarray(0, maxReadBytes - size));
        size = maxReadBytes;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      size += value.length;
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  return { text: new TextDecoder().decode(merged), truncated };
}

async function readPage(url, env) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), readTimeoutMs);
  try {
    let current = url;
    let response;
    for (let hop = 0; hop <= 3; hop++) {
      const parsed = await checkReadableUrl(current, env, controller.signal);
      try {
        response = await fetch(parsed.href, {
          redirect: 'manual',
          headers: {
            'User-Agent': userAgent,
            Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          },
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          const timeout = new Error('读取网页超时'); timeout.status = 504; throw timeout;
        }
        throw error;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) { const error = new Error('网页重定向无效'); error.status = 502; throw error; }
        if (hop === 3) { const error = new Error('网页重定向次数过多'); error.status = 502; throw error; }
        current = new URL(location, parsed).href;
        continue;
      }
      break;
    }
    if (!response.ok) { const error = new Error(`网页返回 HTTP ${response.status}`); error.status = 502; throw error; }
    const contentType = response.headers.get('content-type') || '';
    if (contentType && !/text\/|html|xml|json|javascript/i.test(contentType)) {
      const error = new Error('该链接不是可读取的网页正文'); error.status = 400; throw error;
    }
    const { text, truncated: sizeTruncated } = await readResponseBody(response);
    const extracted = extractReadablePage(text, contentType);
    const truncated = sizeTruncated || extracted.content.length > maxContentChars;
    const content = extracted.content.slice(0, maxContentChars);
    const note = !content
      ? '页面没有可提取的正文，可能需要登录或依赖浏览器脚本渲染'
      : truncated ? '正文较长，已截断' : '';
    return {
      url: current,
      title: (extracted.title || new URL(current).hostname).slice(0, 200),
      content,
      truncated,
      ...(note ? { note } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleRead(request, env) {
  try {
    let body = {};
    try { body = await request.json(); } catch { const error = new Error('请求内容不是有效的 JSON'); error.status = 400; throw error; }
    const target = parseReadUrl(body?.url, env);
    return json(request, 200, await readPage(target, env));
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.status === 504;
    return json(request, timedOut ? 504 : (error?.status || 502), {
      error: { message: timedOut ? '读取网页超时' : (error?.message || '读取网页失败') },
    });
  }
}

async function handleSearch(request, url, env) {
  let query;
  let count;
  try {
    let source;
    if (request.method === 'GET') {
      source = { q: url.searchParams.get('q') || url.searchParams.get('query') || '', count: url.searchParams.get('count') };
    } else {
      let body = {};
      try { body = await request.json(); } catch { throw new Error('请求内容不是有效的 JSON'); }
      source = { q: body?.q ?? body?.query ?? '', count: body?.count };
    }
    ({ query, count } = parseQuery(source.q, source.count));
  } catch (error) {
    return json(request, 400, { error: { message: error.message || '请求无效' } });
  }
  const provider = resolveProvider(env);
  try {
    const { results, provider: usedProvider } = await searchWeb(query, count, env, provider);
    return json(request, 200, { query, provider: usedProvider, results });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return json(request, timedOut ? 504 : 502, { error: { message: timedOut ? '联网搜索超时' : error?.message || '联网搜索失败' } });
  }
}

export default {
  async fetch(request, env) {
    const secret = String(env.SEARCH_KEY || '');
    if (!secret) return notFound();
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    let pathKey = '';
    try { pathKey = decodeURIComponent(parts[0] || ''); } catch { return notFound(); }
    if (!timingSafeEqual(pathKey, secret)) return notFound();
    let routeParts = parts.slice(1);
    if (routeParts.length === 2 && routeParts[0].toLowerCase() === 'websearch') routeParts = routeParts.slice(1);
    if (routeParts.length !== 1) return notFound();
    const route = routeParts[0];
    if (route !== 'health' && route !== 'search' && route !== 'read') return notFound();
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (route === 'health') {
      if (request.method !== 'GET') return notFound();
      return json(request, 200, { ok: true, service: 'orbit-web-search', version: 1, runtime: 'cloudflare-worker', provider: resolveProvider(env) });
    }
    if (route === 'read') {
      if (request.method !== 'POST') return json(request, 405, { error: { message: '只支持 POST' } });
      return handleRead(request, env);
    }
    if (!['GET', 'POST'].includes(request.method)) return json(request, 405, { error: { message: '只支持 GET 或 POST' } });
    return handleSearch(request, url, env);
  },
};
