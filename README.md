# Orbit Chat

两个前端版本共用一套产品代码：

- `vue-app/`：Vue 3 + Vite 版，构建产物供主站发布。
- `index.html`：单文件版，由 `web-server.js` 直接提供。
- `proxy-server.js`：浏览器用的 API 代理，前端把目标上游地址放在
  `X-Orbit-Target-Url` 请求头里交给它转发。
- `cloudflare-worker-proxy.js`：同协议的 Worker 版实现，可选。
- `web-search-server.js`：外挂联网模块，提供搜索与网页正文读取，返回文字结果（标题、链接、摘要或正文）。
- `cloudflare-worker-search.js`：联网模块的 Worker 版实现，可选。

## 本机运行

要求 Node.js `^20.19.0 || >=22.12.0`（Vue 版构建）。

```sh
node web-server.js            # 静态站，默认 127.0.0.1:5500
node proxy-server.js          # API 代理，默认 127.0.0.1:8787
node web-search-server.js     # 联网模块，默认 127.0.0.1:8788
cd vue-app && npm ci && npm run build
```

代理和联网模块无第三方依赖，只用 Node 内置模块，不需要 `npm install`。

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

## 联网搜索与联网模块

对话工具栏开启「联网搜索」后按「联网方式」工作：

- **参数**：发送 `web_search_options`。
- **工具**：发送 `web_search` 工具。
- **DeepSeek**：发送官方服务端工具 `deepseek_web_search` 与 `deepseek_read_url`，并原样保存、回传 `server_tool_calls`（保留 `deepseek_read_url` 的 `signature`）。
- **自定义服务**：前端向模型提供 `web_search` / `read_url` 函数工具，由模型决定是否联网、搜索什么、是否换关键词继续搜索或读取网页；联网服务只负责执行搜索和抓取正文，结果作为工具消息回传给模型，不依赖上游的联网能力。此方式不会向上游发送 `web_search_options` 或 `web_search` / `deepseek_web_search` 等上游联网工具，只发送本地函数工具 `web_search` / `read_url` 供模型选择调用。

前端不会替模型注入本地时间或伪造搜索结果；是否搜索、搜索什么以及是否读取网页都由模型自己决定。询问当前日期或时间时同样由模型判断并调用所选联网方式的搜索能力，未开启联网或接口不提供联网能力时不会凭空得到实时时间。

联网搜索开关、联网方式与「自定义服务」地址在「设置 → 对话策略」和对话工具栏中都可配置，两边保持同步。服务地址默认留空，不预设本机地址，也不要求部署；只有选择「自定义服务」时才显示地址和测试连接。地址输入框和代理一样带最近使用的地址历史，可点选或删除。服务地址只需填到部署入口（如 Worker 域名或网关路径），`/websearch` 及后续接口路径由程序自动拼接，已带 `/websearch` 的地址也不会重复追加。未填写有效地址时，从工具栏选择或发送会被拦下并直接打开设置页填写，不会先发出必然失败的请求。联网服务的测试连接、搜索和读取网页请求由页面直连服务，**不经过「请求代理」**；开启代理时只有对话、模型、润色和生图等 API 请求走代理，两者互不影响。需要公网/穿透访问时把服务地址填成对应的公网 URL，并在服务端设置 `ORBIT_PUBLIC_MODE=1`（Worker 版不受此限）。Node 版公网模式没有路径密钥，公开挂载时请加访问控制；Worker 版用 `SEARCH_KEY` 保护路径。

| 变量 | 默认 | 说明 |
|---|---|---|
| `ORBIT_SEARCH_PORT` | `8788` | 监听端口，只绑 `127.0.0.1` |
| `ORBIT_SEARCH_PROVIDER` | 自动 | `so`（360 搜索）、`bing`、`searxng` 或 `tavily`；不填时按已配置的搜索源自动选择，未配置时默认 `so`（结果为空或失败时回退 Bing RSS） |
| `ORBIT_SO_URL` | `https://www.so.com/s` | 360 搜索地址，可换成可访问的镜像 |
| `ORBIT_SEARXNG_URL` | 空 | SearXNG 实例根地址，使用其 JSON 接口 |
| `ORBIT_TAVILY_API_KEY` | 空 | Tavily API Key |
| `ORBIT_BING_URL` | `https://www.bing.com/search` | Bing RSS 搜索地址，可换成可访问的镜像 |
| `ORBIT_SEARCH_TIMEOUT_MS` | `15000` | 搜索源请求超时 |
| `ORBIT_READ_TIMEOUT_MS` | `15000` | 读取网页超时 |
| `ORBIT_PUBLIC_MODE` | 关闭 | `1` 时允许任意页面来源跨域访问，用于穿透/公网挂载 |
| `ORBIT_READ_ALLOW_PRIVATE` | 关闭 | 仅用于本机联调，允许读取本机/内网地址；公网部署不要开启 |

路由（同时兼容不带 `/websearch` 前缀的根路径；页面会自动在服务地址后补 `/websearch`）：

- `GET /websearch/health`
- `GET /websearch/search?q=&count=`、`POST /websearch/search`（JSON `{ "q": "...", "count": 5 }`），只返回 `{ title, url, snippet }`，结果图片字段会被丢弃。
- `POST /websearch/read`（JSON `{ "url": "https://..." }`），读取并提取网页标题与正文，返回 `{ url, title, content, truncated, note? }`。只允许 HTTP/HTTPS，默认拒绝本机、回环、内网和保留地址（并在 DNS 解析及每次重定向时检查），限制重定向次数、超时（默认 15 秒）、响应大小（1 MB）和正文长度（约 16000 字）。

Worker 版部署后把服务地址填为 `https://<worker 域名>/<SEARCH_KEY>`（页面会自动补 `/websearch`），在 Worker 环境变量/Secret 中配置 `SEARCH_KEY`，可选 `SEARCH_PROVIDER`、`SO_URL`、`SEARXNG_URL`、`TAVILY_API_KEY`、`BING_URL`；路由为 `/<SEARCH_KEY>/websearch/health`、`/<SEARCH_KEY>/websearch/search`、`/<SEARCH_KEY>/websearch/read`（同时兼容不带 `websearch` 的旧路径）。`ALLOW_PRIVATE_READ=1` 同样只用于联调。

## 职责边界

- 仓库只放**通用产品代码**：不写死域名、IP、端口映射、证书、白名单、部署目录，也不依赖部署侧的代码副本。
- 公网入口、域名白名单、限流、TLS、隧道、进程守护由**外部网关与部署**负责，不进仓库。
- 发布即“拉取仓库 → 构建 → 预检 → 切换”，不对仓库文件做合并或二次修改。
- `tests/structure.test.mjs` 会校验上述约束，改动时先跑 `node --test tests/`。