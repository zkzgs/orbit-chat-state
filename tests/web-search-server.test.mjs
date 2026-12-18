import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

const searchScript = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web-search-server.js');
const proxyScript = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'proxy-server.js');

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function startSearch(port, env = {}) {
  const child = spawn(process.execPath, [searchScript], {
    env: { ...process.env, ORBIT_SEARCH_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('search module did not start')), 5000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Orbit Web Search')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('exit', (code) => reject(new Error('search module exited: ' + code)));
  });
}

function startProxy(port) {
  const child = spawn(process.execPath, [proxyScript], {
    env: { ...process.env, ORBIT_PROXY_PORT: String(port), ORBIT_PUBLIC_MODE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('proxy did not start')), 5000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Orbit API Proxy')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('exit', (code) => reject(new Error('proxy exited: ' + code)));
  });
}

async function call(port, pathname, init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, init);
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch {}
  return { status: response.status, payload, text, headers: response.headers };
}

test('health reports service and provider', async (t) => {
  const port = await freePort();
  const module = await startSearch(port, { ORBIT_SEARCH_PROVIDER: 'bing', ORBIT_SEARXNG_URL: '' });
  t.after(() => module.kill());
  const result = await call(port, '/health');
  assert.equal(result.status, 200);
  assert.deepEqual(result.payload, { ok: true, service: 'orbit-web-search', version: 1, provider: 'bing' });
  const prefixed = await call(port, '/websearch/health');
  assert.equal(prefixed.status, 200);
  assert.deepEqual(prefixed.payload, result.payload);
});

test('searxng results are normalized, sanitized, limited and deduplicated', async (t) => {
  let lastUrl = '';
  const provider = await listen((req, res) => {
    lastUrl = req.url;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      results: [
        { title: '  第一 &amp; 条  ', url: 'https://a.test/1', content: '<b>摘要</b> 一' },
        { title: '重复', url: 'https://a.test/1', content: '应去重' },
        { title: '无效链接', url: 'javascript:alert(1)', content: '忽略' },
        { title: '第二条', url: 'https://b.test/2', content: '摘要二' },
        { title: '第三条', url: 'https://c.test/3', content: '摘要三' },
      ],
    }));
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: 'searxng',
    ORBIT_SEARXNG_URL: `http://127.0.0.1:${provider.address().port}`,
  });
  t.after(() => { module.kill(); provider.close(); });

  const post = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '测试 关键词', count: 2 }),
  });
  assert.equal(post.status, 200);
  assert.equal(post.payload.query, '测试 关键词');
  assert.equal(post.payload.provider, 'searxng');
  assert.deepEqual(post.payload.results, [
    { title: '第一 & 条', url: 'https://a.test/1', snippet: '摘要 一' },
    { title: '第二条', url: 'https://b.test/2', snippet: '摘要二' },
  ]);
  const query = new URL(lastUrl, 'http://local').searchParams;
  assert.equal(query.get('q'), '测试 关键词');
  assert.equal(query.get('format'), 'json');

  const get = await call(port, '/search?q=' + encodeURIComponent('另一条') + '&count=1');
  assert.equal(get.status, 200);
  assert.equal(get.payload.results.length, 1);
  assert.equal(get.payload.results[0].url, 'https://a.test/1');

  const prefixed = await call(port, '/websearch/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '前缀路径', count: 1 }),
  });
  assert.equal(prefixed.status, 200);
  assert.equal(prefixed.payload.query, '前缀路径');
  assert.equal(prefixed.payload.results.length, 1);
});

test('bing rss provider parses items without external network', async (t) => {
  const provider = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<?xml version="1.0"?><rss><channel><item><title>甲 &amp; 乙</title><link>https://news.test/a</link><description>&lt;p&gt;甲摘要&lt;/p&gt;</description></item><item><title>丙</title><link>https://news.test/b</link><description>乙摘要</description></item></channel></rss>`);
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: 'bing',
    ORBIT_BING_URL: `http://127.0.0.1:${provider.address().port}/search`,
  });
  t.after(() => { module.kill(); provider.close(); });

  const result = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '新闻' }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.payload.provider, 'bing');
  assert.deepEqual(result.payload.results, [
    { title: '甲 & 乙', url: 'https://news.test/a', snippet: '甲摘要' },
    { title: '丙', url: 'https://news.test/b', snippet: '乙摘要' },
  ]);
});

test('so provider parses 360 search html and is the default', async (t) => {
  const html = `<!doctype html><html><body><ul>
<li class="res-list"><h3 class="res-title"><a href="https://redirect.test/1" data-mdurl="https://a.test/1?x=1&amp;y=2"><em>日本</em>现任首相</a></h3><span data-result-summary=""><em>高市早苗</em>是日本首相</span></li>
<li class="res-list" data-result-type="richsum"><h3 class="res-title "><a href="https://b.test/2">结果二</a></h3><p class="res-desc">摘要<em>二</em></p></li>
<li class="res-list"><h3 class="g-title"><a href="https://skip.test/ad">应跳过</a></h3></li>
<li class="res-list"><h3 class="res-title"><a href="javascript:alert(1)" data-mdurl="javascript:alert(1)">坏链接</a></h3></li>
<li class="res-list"><h3 class="res-title"><a href="https://a.test/1?x=1&amp;y=2" data-mdurl="https://a.test/1?x=1&amp;y=2">重复</a></h3></li>
</ul></body></html>`;
  let lastUrl = '';
  const provider = await listen((req, res) => {
    lastUrl = req.url;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: '',
    ORBIT_SEARXNG_URL: '',
    ORBIT_TAVILY_API_KEY: '',
    ORBIT_SO_URL: `http://127.0.0.1:${provider.address().port}/s`,
  });
  t.after(() => { module.kill(); provider.close(); });

  const health = await call(port, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.payload.provider, 'so');

  const result = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '现在日本首相是谁', count: 2 }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.payload.provider, 'so');
  assert.deepEqual(result.payload.results, [
    { title: '日本现任首相', url: 'https://a.test/1?x=1&y=2', snippet: '高市早苗是日本首相' },
    { title: '结果二', url: 'https://b.test/2', snippet: '摘要二' },
  ]);
  assert.equal(new URL(lastUrl, 'http://local').searchParams.get('q'), '现在日本首相是谁');
});

test('so provider falls back to bing when empty or unavailable', async (t) => {
  const so = await listen((req, res) => {
    if (req.url.includes('fail')) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('down');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><p>没有搜索结果</p></body></html>');
  });
  const bing = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end('<rss><channel><item><title>Bing 回退</title><link>https://bing.test/1</link><description>回退摘要</description></item></channel></rss>');
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: '',
    ORBIT_SEARXNG_URL: '',
    ORBIT_TAVILY_API_KEY: '',
    ORBIT_SO_URL: `http://127.0.0.1:${so.address().port}/s`,
    ORBIT_BING_URL: `http://127.0.0.1:${bing.address().port}/search`,
  });
  t.after(() => { module.kill(); so.close(); bing.close(); });

  for (const q of ['空结果', 'fail']) {
    const result = await call(port, '/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q }),
    });
    assert.equal(result.status, 200);
    assert.equal(result.payload.provider, 'bing');
    assert.deepEqual(result.payload.results, [
      { title: 'Bing 回退', url: 'https://bing.test/1', snippet: '回退摘要' },
    ]);
  }
});

test('invalid requests and upstream failures return clear errors', async (t) => {
  const provider = await listen((req, res) => {
    if (req.url.includes('hang')) return; // 不响应, 触发超时
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('down');
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: 'searxng',
    ORBIT_SEARXNG_URL: `http://127.0.0.1:${provider.address().port}`,
    ORBIT_SEARCH_TIMEOUT_MS: '300',
  });
  t.after(() => { module.kill(); provider.close(); });

  const missing = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '   ' }),
  });
  assert.equal(missing.status, 400);
  assert.match(missing.text, /缺少搜索关键词/);

  const badJson = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(badJson.status, 400);

  const tooLong = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'x'.repeat(501) }),
  });
  assert.equal(tooLong.status, 400);

  const upstreamError = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'normal' }),
  });
  assert.equal(upstreamError.status, 502);
  assert.match(upstreamError.text, /HTTP 503/);

  const timeout = await call(port, '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'hang' }),
  });
  assert.equal(timeout.status, 504);
  assert.match(timeout.text, /超时/);
});

test('cors allows localhost pages by default and any origin in public mode', async (t) => {
  const port = await freePort();
  const module = await startSearch(port, { ORBIT_SEARCH_PROVIDER: 'bing' });
  const publicPort = await freePort();
  const publicModule = await startSearch(publicPort, { ORBIT_SEARCH_PROVIDER: 'bing', ORBIT_PUBLIC_MODE: '1' });
  t.after(() => { module.kill(); publicModule.kill(); });

  const localDenied = await call(port, '/health', { headers: { origin: 'https://evil.test' } });
  assert.equal(localDenied.status, 403);
  const localAllowed = await call(port, '/health', { headers: { origin: 'http://127.0.0.1:4178' } });
  assert.equal(localAllowed.status, 200);
  assert.equal(localAllowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4178');

  const publicAllowed = await call(publicPort, '/health', { headers: { origin: 'https://orbit.example' } });
  assert.equal(publicAllowed.status, 200);
  assert.equal(publicAllowed.headers.get('access-control-allow-origin'), 'https://orbit.example');
});

test('cloudflare worker exposes keyed health/search routes and cors', async (t) => {
  const workerSource = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare-worker-search.js'), 'utf8');
  const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
  const provider = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(`<rss><channel><item><title>Worker 结果</title><link>https://worker.test/1</link><description>摘要</description></item></channel></rss>`);
  });
  t.after(() => provider.close());
  const env = {
    SEARCH_KEY: 'secret-key',
    SEARCH_PROVIDER: 'bing',
    BING_URL: `http://127.0.0.1:${provider.address().port}/search`,
  };

  const wrong = await worker.fetch(new Request('https://worker.test/other/health'), env);
  assert.equal(wrong.status, 404);
  const health = await worker.fetch(new Request('https://worker.test/secret-key/health'), env);
  assert.equal(health.status, 200);
  const healthPayload = {
    ok: true,
    service: 'orbit-web-search',
    version: 1,
    runtime: 'cloudflare-worker',
    provider: 'bing',
  };
  assert.deepEqual(await health.json(), healthPayload);
  const prefixedHealth = await worker.fetch(new Request('https://worker.test/secret-key/websearch/health'), env);
  assert.equal(prefixedHealth.status, 200);
  assert.deepEqual(await prefixedHealth.json(), healthPayload);

  const preflight = await worker.fetch(new Request('https://worker.test/secret-key/search', {
    method: 'OPTIONS',
    headers: { origin: 'https://orbit.example', 'access-control-request-headers': 'content-type' },
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://orbit.example');

  const search = await worker.fetch(new Request('https://worker.test/secret-key/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://orbit.example' },
    body: JSON.stringify({ q: '测试', count: 99 }),
  }), env);
  assert.equal(search.status, 200);
  assert.equal(search.headers.get('access-control-allow-origin'), 'https://orbit.example');
  assert.deepEqual(await search.json(), {
    query: '测试',
    provider: 'bing',
    results: [{ title: 'Worker 结果', url: 'https://worker.test/1', snippet: '摘要' }],
  });

  const prefixedSearch = await worker.fetch(new Request('https://worker.test/secret-key/websearch/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://orbit.example' },
    body: JSON.stringify({ q: '测试', count: 1 }),
  }), env);
  assert.equal(prefixedSearch.status, 200);
  assert.equal((await prefixedSearch.json()).results[0].title, 'Worker 结果');

  const invalid = await worker.fetch(new Request('https://worker.test/secret-key/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  }), env);
  assert.equal(invalid.status, 400);
});

test('cloudflare worker defaults to so search and falls back to bing', async (t) => {
  const workerSource = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare-worker-search.js'), 'utf8');
  const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
  const html = '<ul><li class="res-list"><h3 class="res-title"><a href="https://redirect.test" data-mdurl="https://so.test/1"><em>360</em>结果</a></h3><span data-result-summary>360 摘要</span></li></ul>';
  const so = await listen((req, res) => {
    if (req.url.includes('fail')) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('down');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  const bing = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end('<rss><channel><item><title>Worker 回退</title><link>https://worker-bing.test/1</link><description>摘要</description></item></channel></rss>');
  });
  t.after(() => { so.close(); bing.close(); });
  const env = {
    SEARCH_KEY: 'secret-key',
    SO_URL: `http://127.0.0.1:${so.address().port}/s`,
    BING_URL: `http://127.0.0.1:${bing.address().port}/search`,
  };

  const health = await worker.fetch(new Request('https://worker.test/secret-key/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).provider, 'so');

  const search = await worker.fetch(new Request('https://worker.test/secret-key/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '日本首相', count: 5 }),
  }), env);
  assert.equal(search.status, 200);
  assert.deepEqual(await search.json(), {
    query: '日本首相',
    provider: 'so',
    results: [{ title: '360结果', url: 'https://so.test/1', snippet: '360 摘要' }],
  });

  const fallback = await worker.fetch(new Request('https://worker.test/secret-key/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: '回退', count: 5 }),
  }), { ...env, SO_URL: `http://127.0.0.1:${so.address().port}/fail` });
  assert.equal(fallback.status, 200);
  assert.deepEqual(await fallback.json(), {
    query: '回退',
    provider: 'bing',
    results: [{ title: 'Worker 回退', url: 'https://worker-bing.test/1', snippet: '摘要' }],
  });
});

test('local search module works through the existing proxy tunnel route', async (t) => {
  const provider = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      results: [{ title: '代理链路结果', url: 'https://proxy-chain.test/1', content: '经代理转发' }],
    }));
  });
  const searchPort = await freePort();
  const search = await startSearch(searchPort, {
    ORBIT_SEARCH_PROVIDER: 'searxng',
    ORBIT_SEARXNG_URL: `http://127.0.0.1:${provider.address().port}`,
  });
  const proxyPort = await freePort();
  const proxy = await startProxy(proxyPort);
  t.after(() => { search.kill(); proxy.kill(); provider.close(); });

  const target = `http://127.0.0.1:${searchPort}`;
  const health = await fetch(`http://127.0.0.1:${proxyPort}/proxy`, {
    headers: { 'x-orbit-target-url': `${target}/health` },
  });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, 'orbit-web-search');

  const response = await fetch(`http://127.0.0.1:${proxyPort}/proxy`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-orbit-target-url': `${target}/search`,
      origin: 'http://127.0.0.1:4178',
    },
    body: JSON.stringify({ q: '穿透搜索', count: 3 }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.query, '穿透搜索');
  assert.deepEqual(payload.results, [
    { title: '代理链路结果', url: 'https://proxy-chain.test/1', snippet: '经代理转发' },
  ]);
});


test('read route blocks private targets and invalid urls by default', async (t) => {
  const page = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body><p>不应读取</p></body></html>');
  });
  const port = await freePort();
  const module = await startSearch(port, { ORBIT_SEARCH_PROVIDER: 'bing' });
  t.after(() => { module.kill(); page.close(); });

  const post = (body) => call(port, '/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  const local = await post({ url: `http://127.0.0.1:${page.address().port}/` });
  assert.equal(local.status, 400);
  assert.match(local.text, /不允许读取本机或内网地址/);

  const localhost = await post({ url: `http://localhost:${page.address().port}/` });
  assert.equal(localhost.status, 400);

  const privateIp = await post({ url: 'http://192.168.1.1/' });
  assert.equal(privateIp.status, 400);

  const file = await post({ url: 'file:///etc/passwd' });
  assert.equal(file.status, 400);
  assert.match(file.text, /只支持读取 HTTP 或 HTTPS 链接/);

  const missing = await post({});
  assert.equal(missing.status, 400);
  assert.match(missing.text, /缺少网页链接/);

  const invalid = await post({ url: 'not a url' });
  assert.equal(invalid.status, 400);

  const credentials = await post({ url: 'http://user:pass@example.com/' });
  assert.equal(credentials.status, 400);

  const get = await call(port, '/read');
  assert.equal(get.status, 405);
});

test('read route extracts html title and content, follows redirects and truncates long pages', async (t) => {
  const longText = '长正文'.repeat(7000);
  const page = await listen((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/article' });
      res.end();
      return;
    }
    if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' });
      res.end();
      return;
    }
    if (req.url === '/to-file') {
      res.writeHead(302, { location: 'file:///etc/passwd' });
      res.end();
      return;
    }
    if (req.url === '/plain') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('纯文本\r\n\r\n内容');
      return;
    }
    if (req.url === '/long') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<html><head><title>长页面</title></head><body><p>${longText}</p></body></html>`);
      return;
    }
    if (req.url === '/binary') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from([1, 2, 3]));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>页面 &amp; 标题</title><style>.x{display:none}</style></head><body><article><h1>主标题</h1><p>第一段 &lt;正文&gt;</p><script>alert('bad')</script><!-- hidden --></article></body></html>`);
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: 'bing',
    ORBIT_READ_ALLOW_PRIVATE: '1',
  });
  t.after(() => { module.kill(); page.close(); });

  const post = (body) => call(port, '/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const base = `http://127.0.0.1:${page.address().port}`;

  const article = await post({ url: `${base}/article` });
  assert.equal(article.status, 200);
  assert.equal(article.payload.url, `${base}/article`);
  assert.equal(article.payload.title, '页面 & 标题');
  assert.match(article.payload.content, /主标题/);
  assert.match(article.payload.content, /第一段 <正文>/);
  assert.doesNotMatch(article.payload.content, /alert|display:none|hidden/);
  assert.equal(article.payload.truncated, false);
  assert.equal(article.payload.note, undefined);

  const redirected = await post({ url: `${base}/redirect` });
  assert.equal(redirected.status, 200);
  assert.equal(redirected.payload.url, `${base}/article`);
  assert.equal(redirected.payload.title, '页面 & 标题');

  const plain = await post({ url: `${base}/plain` });
  assert.equal(plain.status, 200);
  assert.equal(plain.payload.content, '纯文本\n\n内容');

  const long = await post({ url: `${base}/long` });
  assert.equal(long.status, 200);
  assert.equal(long.payload.truncated, true);
  assert.equal(long.payload.content.length, 16000);
  assert.match(long.payload.note, /已截断/);

  const binary = await post({ url: `${base}/binary` });
  assert.equal(binary.status, 400);
  assert.match(binary.text, /不是可读取的网页正文/);

  const loop = await post({ url: `${base}/loop` });
  assert.equal(loop.status, 502);
  assert.match(loop.text, /重定向次数过多/);

  const toFile = await post({ url: `${base}/to-file` });
  assert.equal(toFile.status, 400);
  assert.match(toFile.text, /只支持读取 HTTP 或 HTTPS 链接/);
});

test('read route returns clear timeout and http errors', async (t) => {
  const page = await listen((req, res) => {
    if (req.url === '/hang') return;
    res.writeHead(404, { 'content-type': 'text/html' });
    res.end('not found');
  });
  const port = await freePort();
  const module = await startSearch(port, {
    ORBIT_SEARCH_PROVIDER: 'bing',
    ORBIT_READ_ALLOW_PRIVATE: '1',
    ORBIT_READ_TIMEOUT_MS: '200',
  });
  t.after(() => { module.kill(); page.close(); });

  const post = (body) => call(port, '/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const base = `http://127.0.0.1:${page.address().port}`;

  const timeout = await post({ url: `${base}/hang` });
  assert.equal(timeout.status, 504);
  assert.match(timeout.text, /读取网页超时/);

  const notFound = await post({ url: `${base}/missing` });
  assert.equal(notFound.status, 502);
  assert.match(notFound.text, /HTTP 404/);
});

test('cloudflare worker read route validates key, blocks private targets and extracts content', async (t) => {
  const workerSource = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare-worker-search.js'), 'utf8');
  const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
  const page = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Worker 正文</title></head><body><p>读取成功</p></body></html>');
  });
  t.after(() => page.close());
  const target = `http://127.0.0.1:${page.address().port}/page`;
  const request = (env, pathname = '/secret-key/read', init = {}) => worker.fetch(
    new Request('https://worker.test' + pathname, init),
    env,
  );

  const denied = await request({ SEARCH_KEY: 'secret-key' }, '/secret-key/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: target }),
  });
  assert.equal(denied.status, 400);
  assert.match(await denied.text(), /不允许读取本机或内网地址/);

  const wrongKey = await request({ SEARCH_KEY: 'secret-key', ALLOW_PRIVATE_READ: '1' }, '/other/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: target }),
  });
  assert.equal(wrongKey.status, 404);

  const ok = await request({ SEARCH_KEY: 'secret-key', ALLOW_PRIVATE_READ: '1' }, '/secret-key/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://orbit.example' },
    body: JSON.stringify({ url: target }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://orbit.example');
  assert.deepEqual(await ok.json(), {
    url: target,
    title: 'Worker 正文',
    content: '读取成功',
    truncated: false,
  });

  const invalid = await request({ SEARCH_KEY: 'secret-key', ALLOW_PRIVATE_READ: '1' }, '/secret-key/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(invalid.status, 400);

  const get = await request({ SEARCH_KEY: 'secret-key', ALLOW_PRIVATE_READ: '1' }, '/secret-key/read');
  assert.equal(get.status, 405);
});


test('cloudflare worker read rejects hostnames resolving to private addresses', async (t) => {
  const workerSource = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare-worker-search.js'), 'utf8');
  const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
  const dnsRequests = [];
  const dns = await listen((req, res) => {
    const query = new URL(req.url, 'http://local').searchParams;
    const name = query.get('name');
    const type = query.get('type');
    dnsRequests.push({ name, type });
    res.writeHead(200, { 'content-type': 'application/dns-json' });
    if (name === 'rebind.test' && type === 'A')
      res.end(JSON.stringify({ Status: 0, Answer: [{ name, type: 1, TTL: 60, data: '127.0.0.1' }] }));
    else res.end(JSON.stringify({ Status: 0, Answer: [] }));
  });
  t.after(() => dns.close());
  const env = {
    SEARCH_KEY: 'secret-key',
    READ_DNS_ENDPOINT: `http://127.0.0.1:${dns.address().port}/dns-query`,
  };
  const post = (url) => worker.fetch(new Request('https://worker.test/secret-key/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  }), env);

  const privateAnswer = await post('http://rebind.test/private');
  assert.equal(privateAnswer.status, 400);
  assert.match(await privateAnswer.text(), /不允许读取本机或内网地址/);
  assert.ok(dnsRequests.some((item) => item.name === 'rebind.test' && item.type === 'A'));

  const unresolved = await post('http://empty.test/');
  assert.equal(unresolved.status, 502);
  assert.match(await unresolved.text(), /无法解析网页域名/);
});
