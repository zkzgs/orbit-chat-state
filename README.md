# Orbit Chat

两个前端版本共用一套产品代码：

- `vue-app/`：Vue 3 + Vite 版，构建产物供主站发布。
- `index.html`：单文件版，由 `web-server.js` 直接提供。
- `proxy-server.js`：浏览器用的 API 代理，前端把目标上游地址放在
  `X-Orbit-Target-Url` 请求头里交给它转发。
- `cloudflare-worker-proxy.js`：同协议的 Worker 版实现，可选。

## 本机运行

要求 Node.js `^20.19.0 || >=22.12.0`（Vue 版构建）。

```sh
node web-server.js            # 静态站，默认 127.0.0.1:5500
node proxy-server.js          # API 代理，默认 127.0.0.1:8787
cd vue-app && npm ci && npm run build
```

代理无第三方依赖，只用 Node 内置模块，不需要 `npm install`。

## 代理配置

全部通过环境变量，默认值即本机行为：

| 变量 | 默认 | 说明 |
|---|---|---|
| `ORBIT_PROXY_PORT` | `8787` | 监听端口，只绑 `127.0.0.1` |
| `ORBIT_PUBLIC_MODE` | 关闭 | `1` 时启用公网守卫：拒绝 IP、内网地址、账号密码和非 80/443 端口，并把 DNS 解析结果钉在连接上 |
| `ORBIT_PROXY_TIMEOUT_MS` | 10 分钟 | 普通请求的上游空闲超时 |
| `ORBIT_PROXY_IMAGE_TIMEOUT_MS` | 13 分钟 | 生图/改图请求的上游空闲超时，走独立连接 |
| `ORBIT_UPSTREAM_PROXY` | 系统代理 | 本机出站代理；公网模式下一律直连 |
| `ORBIT_PROXY_DIAGNOSTICS_MODULE` | 不加载 | 可选的诊断模块路径，仅用于日志与关联编号 |

路由：`GET /health`、任意方法 `/proxy`。

## 职责边界

- 仓库只放**通用产品代码**：不写死域名、IP、端口映射、证书、白名单、部署目录，也不依赖部署侧的代码副本。
- 公网入口、域名白名单、限流、TLS、隧道、进程守护由**外部网关与部署**负责，不进仓库。
- 发布即“拉取仓库 → 构建 → 预检 → 切换”，不对仓库文件做合并或二次修改。
- `tests/structure.test.mjs` 会校验上述约束，改动时先跑 `node --test tests/`。