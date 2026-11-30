import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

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

function listen(handler, port = 0) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function startProxy(port, env = {}) {
  const child = spawn(process.execPath, [proxyScript], {
    env: { ...process.env, ORBIT_PROXY_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe']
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

async function call(port, target, pathname = '/proxy', init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    ...init,
    headers: { 'x-orbit-target-url': target, 'content-type': 'application/json', ...(init.headers || {}) }
  });
  return { status: response.status, text: await response.text(), headers: response.headers };
}

test('local mode forwards to loopback target', async (t) => {
  const upstream = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '0' });
  t.after(() => { proxy.kill(); upstream.close(); });

  const result = await call(port, `http://127.0.0.1:${upstream.address().port}/echo`, '/proxy', { method: 'POST', body: '{}' });
  assert.equal(result.status, 200);
  assert.match(result.text, /"ok":true/);
});

test('public mode rejects IP, non-standard port and credentials', async (t) => {
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '1' });
  t.after(() => proxy.kill());

  const ip = await call(port, 'http://127.0.0.1/echo');
  assert.equal(ip.status, 400);
  assert.match(ip.text, /不允许 IP/);

  const badPort = await call(port, 'http://example.com:8443/echo');
  assert.equal(badPort.status, 400);
  assert.match(badPort.text, /80 和 443/);

  const credentials = await call(port, 'http://user:pass@example.com/echo');
  assert.equal(credentials.status, 400);
  assert.match(credentials.text, /用户名或密码/);
});

test('invalid target protocol returns 400', async (t) => {
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '0' });
  t.after(() => proxy.kill());

  const result = await call(port, 'ftp://example.com/echo');
  assert.equal(result.status, 400);
});

test('upstream reset returns classified 502', async (t) => {
  const upstream = await listen((req) => { req.socket.destroy(); });
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '0' });
  t.after(() => { proxy.kill(); upstream.close(); });

  const result = await call(port, `http://127.0.0.1:${upstream.address().port}/reset`, '/proxy', { method: 'POST', body: '{}' });
  assert.equal(result.status, 502);
  assert.match(result.text, /ECONNRESET/);
  assert.equal(result.headers.get('x-orbit-proxy-stage'), 'upstream-connection');
});

test('image path uses the longer idle timeout and returns 504', async (t) => {
  const upstream = await listen((req, res) => {
    if (req.url === '/v1/images/edits') return; // 永不响应
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"models":[]}');
  });
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '0', ORBIT_PROXY_IMAGE_TIMEOUT_MS: '400' });
  t.after(() => { proxy.kill(); upstream.close(); });

  const started = Date.now();
  const image = await call(port, `http://127.0.0.1:${upstream.address().port}/v1/images/edits`, '/proxy', { method: 'POST', body: '{}' });
  assert.equal(image.status, 504);
  assert.match(image.text, /ETIMEDOUT/);
  assert.ok(Date.now() - started < 5000, '图片路径应使用短测试超时');

  const normal = await call(port, `http://127.0.0.1:${upstream.address().port}/v1/models`, '/proxy');
  assert.equal(normal.status, 200, '普通接口不应套用图片超时');
});

test('internal headers are stripped before upstream', async (t) => {
  const upstream = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.headers));
  });
  const port = await freePort();
  const proxy = await startProxy(port, { ORBIT_PUBLIC_MODE: '0' });
  t.after(() => { proxy.kill(); upstream.close(); });

  const result = await call(port, `http://127.0.0.1:${upstream.address().port}/echo`, '/proxy', {
    method: 'POST', body: '{}',
    headers: { 'x-orbit-request-id': 'probe-id', 'x-orbit-proxy-stage': 'probe-stage', 'x-orbit-error-source': 'probe-source' }
  });
  assert.doesNotMatch(result.text, /probe-id/);
  assert.doesNotMatch(result.text, /probe-stage/);
  assert.doesNotMatch(result.text, /probe-source/);
});