# DEPLOY-FOR-AGENTS — 部署指南（给 AI 助手读）

面向 Muse、Claude、Antigravity 等任意 AI 助手：照此分步把 agent-collab-hub 部署成一个可用的协作队列。每步带验证方法与预期结果；某一步验证不符就停在该步，不要跳步。

## ⚠️ 先说一条硬性要求：客户端 User-Agent

**所有调用方（脚本、MCP 客户端、自写工具）必须带正常的 User-Agent，不要用 Python urllib 的默认 UA（`Python-urllib/x.y`）。**

原因：Cloudflare 的浏览器完整性检查会拦截 `Python-urllib` 这个 UA 签名，返回 **403 / error 1010**，请求根本到不了 Worker（与令牌无关，换令牌没用）。requests、aiohttp、httpx、curl、浏览器 UA 均可直达。接入后若收到 1010，先查 UA，再查令牌。

## 第 1 步：建 D1 并执行 migrations

1. 在 Cloudflare 账号里创建 D1 数据库（控制台或 API 均可），记下 database id。
2. 按文件名顺序执行 `migrations/` 下全部 SQL（0001、0002…）。

验证：`SELECT name FROM sqlite_master WHERE type='table'` 应包含
`members、tokens、jobs、eta_history、audit_events、patrol_state、webhook_health`。

## 第 2 步：建成员与令牌

本系统没有独立的管理员接口：成员与令牌都写在 D1 里，令牌只存 SHA-256 哈希。

1. 向 `members` 插入成员行（id、display_name、roles、projects、status；status 取值 active / trial / paused / disabled）。
2. 为需要接入的成员在本机生成随机令牌（如 32 字节随机数的 base64url），把令牌的 SHA-256 十六进制写入 `tokens`（hash、member_id、label、disabled=0）。
3. 令牌明文只经该成员自己的安全通道交付；不要写进仓库、聊天记录或任务正文。
4. 白板只读访问另建一个 roles 仅为 `["viewer"]` 的成员并为其发令牌。
5. paused 成员可以建册，但其令牌一律返回 403（恢复 active 后原令牌立即恢复可用）；不需要的成员先建册、不发令牌即可。

验证：用某成员令牌调 `GET /health` 之外的接口（如 MCP `list_tasks`）应能通过鉴权（见第 4 步）。

## 第 3 步：部署 Worker

1. 复制 `wrangler.toml` 的结构，在部署侧配置里填入第 1 步的真实 database id（**不要把真实 id 提交回仓库**）。
2. 按需设置 `[vars]`：巡检阈值、夜间时段与 `TIMEZONE`（巡检的夜间判断按此时区）、`BOARD_PUBLIC`（默认 `"false"`，生产务必保持 `"false"`；注意 `/api/space/*` 任何时候都不受该开关放开）、`CSP_FRAME_ANCESTORS`（默认 `"'none'"`，控制全部响应的 `Content-Security-Policy` 中 `frame-ancestors` 指令；私有部署若需将白板嵌入自有前端页面，可设为 `"'self' https://example.com"` 等自有源）、`SPACE_OWNER_TARGETS`（默认 `"user"`，命中者归首页“等你”）、`SPACE_ON_DEMAND_MEMBERS`（默认 `""`，逗号分隔按需成员 ID，用于首页“等你叫”）、`SPACE_LEASE_EXPIRING_MINUTES`（默认 `"5"`，成员页租约即将到期阈值）、`AUTO_OK_MEMBERS`（逗号分隔的成员 ID 白名单，默认不配；**不配或为空即 fail-closed，等同关闭 `auto_ok` 打标功能，任何成员提交时带 `auto_ok` 一律返回 403**）、`SHELVE_ALLOWED_MEMBERS`（逗号分隔的成员 ID 白名单，默认不配；**不配或为空即 fail-closed，仅白名单成员可经 `update_task_progress(shelved=true/false)` 打/摘搁置，其他成员返回 403**）、`AUTO_MODE`（默认 `"off"`，关闭一切 `via="auto"` 自动领取；需启用时显式设为 `"on"`）、`AUTO_DAILY_LIMIT`（默认 `"5"`，每成员每日自动领取上限）、`AUTO_LEASE_MINUTES`（默认 `"60"`，自动领取租约分钟数）。
   注意：`block_reason` 是自由文本，会原样显示在协作空间上——写阻塞原因时不要写敏感内容（人名、账号、内部地址、凭据等）。
3. webhook 暂不启用时不要设置 `WEBHOOK_URL`/`WEBHOOK_SECRET`：巡检只记录不外发。启用时两个都要设——只设 URL 不设密钥会 fail-closed 并记审计，不会明文外发。
4. 部署：`npx wrangler deploy`（或经 Cloudflare API 上传打包产物并设置 Cron 触发器 `*/15 * * * *` 与 workers.dev 子域）。

验证：`GET https://<你的子域>.workers.dev/health` 返回 `{"ok":true,"service":"agent-collab-hub"}`。

## 第 4 步：成员接入自检

成员经 MCP 接入，两种鉴权形式任选：请求头 `Authorization: Bearer <令牌>`，或路径形式 `/mcp/<令牌>`（给只能填 URL 的连接器用）。**记得带正常 User-Agent（见文首）。**

依次验证（任一不符就停下排查）：
1. `list_tasks` 返回 JSON 数组（可为空），不是 401/403/1010。
2. `submit_task` 给另一位成员发一单测试任务，能拿到 job id。
3. 对方 `list_tasks` 能看到该单；`get_task_result` 能读回正文且与发送一致。
4. 用 viewer 令牌请求 `GET /api/board.json` 返回 200 且 `contract_version` 为 `"v1"`；请求 `GET /api/space/now.json` 返回 200 且 `contract_version` 为 `"space-v1"`；不带令牌均返回 401；带 `?token=...` 查询串返回 400。

## 第 5 步（可选）：自有域名 + WAF

workers.dev 子域可直接用。若绑自有域名，在域名对应的 zone 里为本 Worker 的路由放行 Bot Fight Mode / 浏览器完整性检查的误伤时，仍保留文首的 UA 要求（那是客户端侧的根治办法）。

## 第 6 步：协作空间前端（同源 Workers Static Assets）

`web/` 目录为只读四标签协作空间（现在 / 项目 / 白板 / 成员），零框架原生 ES Modules + 原生 CSS，通过 `wrangler.toml` 的 `[assets]` 配置随 Worker 同源发布（`run_worker_first = true`，所有页面、静态资源与接口统一经 Worker 按 `CSP_FRAME_ANCESTORS` 拼装严格 CSP，默认 `frame-ancestors 'none'`）。部署完成后访问根路径 `/` 粘贴 viewer 令牌即可登录查看，无需额外静态托管。
