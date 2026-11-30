'use strict';

const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const dns = require('node:dns');
const net = require('node:net');
const { execFileSync } = require('node:child_process');

// 公网部署可选挂载的诊断模块: 只在设置环境变量时加载, 本机使用不受影响
const diagnostics = process.env.ORBIT_PROXY_DIAGNOSTICS_MODULE
  ? require(process.env.ORBIT_PROXY_DIAGNOSTICS_MODULE) : null;

const host = '127.0.0.1';
const port = Number(process.env.ORBIT_PROXY_PORT || process.argv[2] || 8787);
const publicMode = process.env.ORBIT_PUBLIC_MODE === '1';
const requestTimeout = Number(process.env.ORBIT_PROXY_TIMEOUT_MS) || 10 * 60 * 1000;
const imageRequestTimeout = Number(process.env.ORBIT_PROXY_IMAGE_TIMEOUT_MS) || 13 * 60 * 1000;
const imageWritePaths = new Set(['/v1/images/generations', '/v1/images/edits']);
const targetHeader = 'x-orbit-target-url';
const blockedRequestHeaders = new Set([
  'host',
  'connection',
  'proxy-connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'origin',
  'referer',
  targetHeader,
  'x-orbit-proxy-stage',
  'x-orbit-error-source',
  'x-orbit-request-id',
  'x-orbit-internal-entry',
  'x-orbit-internal-signature'
]);
const blockedResponseHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'x-orbit-proxy-stage'
]);

function getUpstreamProxy() {
  let value = process.env.ORBIT_UPSTREAM_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!value && process.platform === 'win32') {
    let systemProxy = '';
    try {
      systemProxy = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$settings = Get-ItemProperty -LiteralPath 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings'; if ($settings.ProxyEnable -eq 1) { $settings.ProxyServer }"], { encoding: 'utf8', windowsHide: true }).trim();
    } catch {
      // 读取系统代理只是便利功能, 失败时保持直连, 不影响代理服务启动
    }
    if (systemProxy.includes('=')) {
      const entries = systemProxy.split(';');
      systemProxy = (entries.find((item) => item.startsWith('https=')) || entries.find((item) => item.startsWith('http=')) || '').replace(/^https?=/, '');
    }
    value = systemProxy;
  }
  if (!value) return null;
  const proxy = new URL(value.includes('://') ? value : `http://${value}`);
  if (!['http:', 'https:'].includes(proxy.protocol)) throw new Error('上游代理只支持 HTTP 或 HTTPS');
  return proxy;
}

function createUpstreamAgent(proxy) {
  const agent = new https.Agent();
  // Node 的 HTTPS 请求需要显式建立隧道, 才会使用系统网络代理
  agent.createConnection = (options, callback) => {
    const authority = `${options.host}:${options.port}`;
    const headers = { Host: authority };
    if (proxy.username || proxy.password) headers['Proxy-Authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`;
    const transport = proxy.protocol === 'https:' ? https : http;
    const connectRequest = transport.request(proxy, { method: 'CONNECT', path: authority, headers });
    connectRequest.on('connect', (upstreamResponse, socket, head) => {
      if (upstreamResponse.statusCode !== 200) {
        socket.destroy();
        callback(new Error(`上游代理连接失败: HTTP ${upstreamResponse.statusCode}`));
        return;
      }
      if (head.length) socket.unshift(head);
      callback(null, tls.connect({ ...options, socket, servername: options.servername || options.host }));
    });
    connectRequest.setTimeout(30 * 1000, () => connectRequest.destroy(new Error('连接上游代理超时')));
    connectRequest.on('error', callback);
    connectRequest.end();
  };
  return agent;
}

// 公网模式不继承系统代理, 全部直连
const upstreamProxy = publicMode ? null : getUpstreamProxy();
const upstreamAgent = upstreamProxy ? createUpstreamAgent(upstreamProxy) : undefined;

function isAllowedOrigin(origin) {
  if (!origin || origin === 'null') return true;
  try {
    const hostname = new URL(origin).hostname;
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch (error) {
    return false;
  }
}

function setCorsHeaders(request, response) {
  const origin = request.headers.origin;
  response.setHeader('Access-Control-Allow-Origin', origin || '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || 'Authorization, Content-Type, X-Orbit-Target-Url');
  response.setHeader('Access-Control-Expose-Headers', '*');
  response.setHeader('Vary', 'Origin');
}

function sendJson(request, response, status, payload) {
  setCorsHeaders(request, response);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function getTargetUrl(request) {
  const value = request.headers[targetHeader];
  if (!value || Array.isArray(value)) throw new Error('缺少目标接口地址');
  const target = new URL(value);
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('目标接口只支持 HTTP 或 HTTPS');
  if (publicMode) {
    // 公网入口不能当开放代理用: 只允许公网域名走标准端口
    if (target.username || target.password) throw new Error('目标地址不允许包含用户名或密码');
    if (target.port && !['80', '443'].includes(target.port)) throw new Error('公网代理仅支持 80 和 443 端口');
    if (net.isIP(target.hostname.replace(/^\[|\]$/g, ''))) throw new Error('公网代理不允许 IP 地址目标，请使用公网域名');
  }
  return target;
}

function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    // 只放行可全局路由的 IPv4, 并把解析结果钉在这次连接上, 防止 DNS rebinding
    const address = addresses.find(({ address, family }) => {
      if (family !== 4) return false;
      const [a, b, c] = address.split('.').map(Number);
      return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2)) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113));
    });
    if (!address) return callback(new Error('目标没有允许访问的公网 IPv4 地址'));
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  });
}

function getForwardHeaders(headers) {
  const internal = diagnostics
    ? [diagnostics.ID, diagnostics.STAGE, diagnostics.SOURCE, ...(diagnostics.internalHeaders || [])]
    : [];
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !blockedRequestHeaders.has(name) && !internal.includes(name) && !name.startsWith('sec-')));
}

function isImageGenerationRequest(method, target) {
  return method === 'POST' && (imageWritePaths.has(target.pathname) ||
    /:generateContent$/.test(target.pathname));
}

function forwardRequest(request, response, trace) {
  let target;
  try {
    target = getTargetUrl(request);
  } catch (error) {
    trace?.mark('upstream-connection', 'target-invalid');
    for (const [name, value] of Object.entries(trace?.responseHeaders({}, 400) || {})) response.setHeader(name, value);
    sendJson(request, response, 400, { error: { message: error.message } });
    return;
  }

  const transport = target.protocol === 'https:' ? https : http;
  const imageWrite = isImageGenerationRequest(request.method, target);
  const startedAt = Date.now();
  trace?.target(target);
  trace?.mark('upstream-connection');
  let timedOut = false;
  let receivedHeaders = false;
  const upstreamRequest = transport.request(target, {
    method: request.method,
    headers: getForwardHeaders(request.headers),
    // 生图/改图上传耗时长且不可重放, 不复用可能已被上游关掉的长连接
    agent: imageWrite ? false : target.protocol === 'https:' ? upstreamAgent : undefined,
    timeout: imageWrite ? imageRequestTimeout : requestTimeout,
    lookup: publicMode ? publicLookup : undefined
  }, (upstreamResponse) => {
    receivedHeaders = true;
    const status = upstreamResponse.statusCode || 502;
    trace?.received(status, 'upstream-response');
    const headers = { ...upstreamResponse.headers };
    trace?.responseHeaders(headers, status);
    Object.entries(headers).forEach(([name, value]) => {
      if (!blockedResponseHeaders.has(name) && value !== undefined) response.setHeader(name, value);
    });
    setCorsHeaders(request, response);
    response.setHeader('X-Orbit-Proxy-Stage', 'upstream-response');
    response.writeHead(status, upstreamResponse.statusMessage || '');
    upstreamResponse.once('error', () => {
      trace?.mark('upstream-response', timedOut ? 'upstream-idle-timeout' : 'upstream-response-interrupted');
      response.destroy();
    });
    upstreamResponse.pipe(response);
    if (!trace) upstreamResponse.on('end', () => {
      console.log(`${request.method} ${target.origin}${target.pathname} -> ${upstreamResponse.statusCode} (${Date.now() - startedAt}ms)`);
    });
  });

  upstreamRequest.once('timeout', () => {
    timedOut = true;
    upstreamRequest.destroy(new Error('上游请求超时'));
  });
  upstreamRequest.once('finish', () => trace?.uploadFinished());
  upstreamRequest.on('error', (error) => {
    if (response.destroyed) return;
    const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(error.code) ? error.code : 'upstream-error';
    trace?.mark(receivedHeaders ? 'upstream-response' : 'upstream-connection', timedOut ? 'upstream-idle-timeout' : code);
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    const status = timedOut ? 504 : 502;
    const message = timedOut ? '等待上游响应超时'
      : ['ECONNRESET', 'EPIPE'].includes(code) ? '上游连接提前中断，任务结果未知' : '无法连接上游接口';
    response.setHeader('X-Orbit-Proxy-Stage', 'upstream-connection');
    for (const [name, value] of Object.entries(trace?.responseHeaders({}, status) || {})) response.setHeader(name, value);
    request.unpipe(upstreamRequest);
    request.resume();
    sendJson(request, response, status, { error: { message, code: timedOut ? 'ETIMEDOUT' : code } });
  });
  request.on('aborted', () => upstreamRequest.destroy());
  response.on('close', () => {
    if (!response.writableFinished) upstreamRequest.destroy();
  });
  request.pipe(upstreamRequest);
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid proxy port');
  process.exit(1);
}

const server = http.createServer((request, response) => {
  if (!isAllowedOrigin(request.headers.origin)) {
    sendJson(request, response, 403, { error: { message: '只允许本机页面访问代理' } });
    return;
  }
  if (request.method === 'OPTIONS') {
    setCorsHeaders(request, response);
    response.writeHead(204);
    response.end();
    return;
  }
  const pathname = new URL(request.url, `http://${host}:${port}`).pathname;
  if (request.method === 'GET' && pathname === '/health') {
    diagnostics?.begin(request, response, 'proxy', '/health');
    sendJson(request, response, 200, { ok: true, service: 'orbit-api-proxy', version: 1 });
    return;
  }
  if (pathname === '/proxy') {
    forwardRequest(request, response, diagnostics?.begin(request, response, 'proxy', '/proxy'));
    return;
  }
  sendJson(request, response, 404, { error: { message: '未找到代理路由' } });
});

server.requestTimeout = 0;
server.headersTimeout = 60 * 1000;
server.listen(port, host, () => {
  console.log(`Orbit API Proxy: http://${host}:${port}`);
  console.log(upstreamProxy ? `HTTPS upstream proxy: ${upstreamProxy.origin}` : 'HTTPS upstream: direct');
  console.log(publicMode ? 'Public mode: domain-only targets with pinned public IPv4' : 'Local mode: any target allowed');
  console.log('Keep this window open while using the proxy. Press Ctrl+C to stop.');
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : error.message);
  process.exit(1);
});