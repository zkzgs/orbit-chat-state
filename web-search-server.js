'use strict';

const http = require('node:http');
const dns = require('node:dns/promises');

// Orbit 外挂联网模块: 浏览器把问题发给这里, 由服务端调用搜索源并只返回文字结果。
// 搜索源和密钥都留在服务端, 前端只需填写模块地址。
const host = '127.0.0.1';
const port = Number(process.env.ORBIT_SEARCH_PORT || process.argv[2] || 8788);
const publicMode = process.env.ORBIT_PUBLIC_MODE === '1';
const timeoutMs = Number(process.env.ORBIT_SEARCH_TIMEOUT_MS) || 15000;
const readTimeoutMs = Number(process.env.ORBIT_READ_TIMEOUT_MS) || 15000;
const allowPrivateRead = process.env.ORBIT_READ_ALLOW_PRIVATE === '1';
const maxReadBytes = 1024 * 1024;
const maxContentChars = 16000;
const maxQueryLength = 500;
const maxCount = 10;
const defaultCount = 5;
const maxBodyBytes = 64 * 1024;
const userAgent = 'Mozilla/5.0 (compatible; OrbitWebSearch/1.0)';
const searchPageUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const providers = ['so', 'bing', 'searxng', 'tavily'];
function resolveProvider() {
  const explicit = String(process.env.ORBIT_SEARCH_PROVIDER || '').trim().toLowerCase();
  if (explicit) {
    if (!providers.includes(explicit)) throw new Error(`不支持的搜索源: ${explicit} (可选: ${providers.join(', ')})`);
    return explicit;
  }
  if (process.env.ORBIT_SEARXNG_URL) return 'searxng';
  if (process.env.ORBIT_TAVILY_API_KEY) return 'tavily';
  return 'so';
}
const provider = resolveProvider();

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
    results.push({
      title: title.slice(0, 200),
      url: url.slice(0, 2048),
      snippet: snippet.slice(0, 400),
    });
    if (results.length >= count) break;
  }
  return results;
}

async function fetchWithTimeout(url, options = {}) {
  return fetch(url, {
    ...options,
    redirect: 'follow',
    headers: { 'User-Agent': userAgent, ...(options.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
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

async function searchSo(query, count) {
  const url = new URL(process.env.ORBIT_SO_URL || 'https://www.so.com/s');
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

async function searchBing(query, count) {
  const url = new URL(process.env.ORBIT_BING_URL || 'https://www.bing.com/search');
  url.searchParams.set('format', 'rss');
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(count));
  const response = await fetchWithTimeout(url, {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
  });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  return parseBingRss(await response.text());
}

async function searchSearxng(query, count) {
  const base = String(process.env.ORBIT_SEARXNG_URL || '').trim();
  if (!base) throw new Error('未配置 ORBIT_SEARXNG_URL');
  const url = new URL(`${base.replace(/\/+$/, '')}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('count', String(count));
  const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.results)) throw new Error('搜索服务返回格式不正确');
  return payload.results.map((item) => ({
    title: item?.title,
    url: item?.url,
    snippet: item?.content || item?.snippet || '',
  }));
}

async function searchTavily(query, count) {
  const key = String(process.env.ORBIT_TAVILY_API_KEY || '').trim();
  if (!key) throw new Error('未配置 ORBIT_TAVILY_API_KEY');
  const endpoint = process.env.ORBIT_TAVILY_URL || 'https://api.tavily.com/search';
  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: count, search_depth: 'basic' }),
  });
  if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.results)) throw new Error('搜索服务返回格式不正确');
  return payload.results.map((item) => ({
    title: item?.title,
    url: item?.url,
    snippet: item?.content || item?.snippet || '',
  }));
}

async function search(query, count) {
  if (provider === 'searxng')
    return { results: normalizeResults(await searchSearxng(query, count), count), provider };
  if (provider === 'tavily')
    return { results: normalizeResults(await searchTavily(query, count), count), provider };
  if (provider === 'bing')
    return { results: normalizeResults(await searchBing(query, count), count), provider };
  let soError;
  try {
    const results = normalizeResults(await searchSo(query, count), count);
    if (results.length) return { results, provider: 'so' };
  } catch (error) {
    soError = error;
  }
  try {
    return { results: normalizeResults(await searchBing(query, count), count), provider: 'bing' };
  } catch (error) {
    throw soError || error;
  }
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isPrivateAddress(address) {
  const value = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!value) return true;
  if (value === '::' || value === '::1') return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(value) || /^fe[89ab][0-9a-f]?:/.test(value) || /^ff[0-9a-f]{2}:/.test(value)) return true;
  const mapped = value.match(/^::ffff:(.+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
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

async function assertReadableUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw httpError('网页链接无效', 400);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw httpError('只支持读取 HTTP 或 HTTPS 链接', 400);
  if (parsed.username || parsed.password) throw httpError('网页链接不能包含登录信息', 400);
  const hostname = parsed.hostname.toLowerCase();
  if (allowPrivateRead) return parsed;
  if (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || hostname.endsWith('.home.arpa')
    || isPrivateAddress(hostname)
  ) throw httpError('不允许读取本机或内网地址', 400);
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw httpError('无法解析网页域名', 502);
  }
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address)))
    throw httpError('不允许读取本机或内网地址', 400);
  return parsed;
}

function parseReadUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw httpError('缺少网页链接', 400);
  if (raw.length > 2048) throw httpError('网页链接过长', 400);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw httpError('网页链接无效', 400);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw httpError('只支持读取 HTTP 或 HTTPS 链接', 400);
  return parsed.href;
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
      const chunk = Buffer.from(value);
      if (size + chunk.length > maxReadBytes) {
        chunks.push(chunk.subarray(0, maxReadBytes - size));
        size = maxReadBytes;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
      size += chunk.length;
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated };
}

async function readPage(url) {
  let current = url;
  const signal = AbortSignal.timeout(readTimeoutMs);
  let response;
  for (let hop = 0; hop <= 3; hop++) {
    const parsed = await assertReadableUrl(current);
    response = await fetch(parsed.href, {
      redirect: 'manual',
      headers: {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      signal,
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw httpError('网页重定向无效', 502);
      if (hop === 3) throw httpError('网页重定向次数过多', 502);
      current = new URL(location, parsed).href;
      continue;
    }
    break;
  }
  if (!response.ok) throw httpError(`网页返回 HTTP ${response.status}`, 502);
  const contentType = response.headers.get('content-type') || '';
  if (contentType && !/text\/|html|xml|json|javascript/i.test(contentType))
    throw httpError('该链接不是可读取的网页正文', 400);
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
}

function isAllowedOrigin(origin) {
  if (publicMode || !origin || origin === 'null') return true;
  try {
    const hostname = new URL(origin).hostname;
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function setCorsHeaders(request, response) {
  const origin = request.headers.origin;
  response.setHeader('Access-Control-Allow-Origin', origin || '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || 'Content-Type');
  response.setHeader('Access-Control-Expose-Headers', '*');
  response.setHeader('Vary', 'Origin');
}

function sendJson(request, response, status, payload) {
  setCorsHeaders(request, response);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) {
        reject(new Error('请求内容过大'));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求内容不是有效的 JSON'));
      }
    });
    request.on('error', reject);
  });
}

function parseQuery(value, countValue) {
  const query = typeof value === 'string' ? value.trim() : '';
  if (!query) throw new Error('缺少搜索关键词');
  if (query.length > maxQueryLength) throw new Error(`搜索关键词不能超过 ${maxQueryLength} 个字符`);
  const count = Number.isInteger(Number(countValue)) && Number(countValue) > 0
    ? Math.min(Number(countValue), maxCount) : defaultCount;
  return { query, count };
}

const server = http.createServer(async (request, response) => {
  if (!isAllowedOrigin(request.headers.origin)) {
    sendJson(request, response, 403, { error: { message: '只允许本机页面访问联网模块' } });
    return;
  }
  if (request.method === 'OPTIONS') {
    setCorsHeaders(request, response);
    response.writeHead(204);
    response.end();
    return;
  }
  let url;
  try {
    url = new URL(request.url, `http://${host}:${port}`);
  } catch {
    sendJson(request, response, 400, { error: { message: '请求地址无效' } });
    return;
  }
  const pathname = url.pathname.replace(/^\/websearch(?=\/|$)/i, '') || '/';
  if (request.method === 'GET' && pathname === '/health') {
    sendJson(request, response, 200, { ok: true, service: 'orbit-web-search', version: 1, provider });
    return;
  }
  if (pathname === '/read') {
    if (request.method !== 'POST') {
      sendJson(request, response, 405, { error: { message: '只支持 POST' } });
      return;
    }
    try {
      const body = await readJsonBody(request);
      const target = parseReadUrl(body?.url);
      const page = await readPage(target);
      sendJson(request, response, 200, page);
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      const status = timedOut ? 504 : (error?.status || 502);
      const message = timedOut ? '读取网页超时' : (error?.message || '读取网页失败');
      sendJson(request, response, status, { error: { message } });
    }
    return;
  }
  if (pathname !== '/search') {
    sendJson(request, response, 404, { error: { message: '未找到联网模块路由' } });
    return;
  }
  if (!['GET', 'POST'].includes(request.method)) {
    sendJson(request, response, 405, { error: { message: '只支持 GET 或 POST' } });
    return;
  }
  let query;
  let count;
  try {
    let source;
    if (request.method === 'GET') {
      source = { q: url.searchParams.get('q') || url.searchParams.get('query') || '', count: url.searchParams.get('count') };
    } else {
      const body = await readJsonBody(request);
      source = { q: body?.q ?? body?.query ?? '', count: body?.count };
    }
    ({ query, count } = parseQuery(source.q, source.count));
  } catch (error) {
    sendJson(request, response, 400, { error: { message: error.message || '请求无效' } });
    return;
  }
  try {
    const { results, provider: usedProvider } = await search(query, count);
    sendJson(request, response, 200, { query, provider: usedProvider, results });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    const status = timedOut ? 504 : 502;
    const message = timedOut ? '联网搜索超时' : (error?.message || '联网搜索失败');
    sendJson(request, response, status, { error: { message } });
  }
});

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid search port');
  process.exit(1);
}

server.requestTimeout = timeoutMs + 5000;
server.headersTimeout = 60 * 1000;
server.listen(port, host, () => {
  console.log(`Orbit Web Search: http://${host}:${port}`);
  console.log(`Provider: ${provider}`);
  console.log(publicMode ? 'Public mode: any page origin allowed' : 'Local mode: only localhost pages allowed');
  console.log('Keep this window open while using web search. Press Ctrl+C to stop.');
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : error.message);
  process.exit(1);
});
