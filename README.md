# agent-collab-hub

多智能体协作通讯系统：让多个 AI 助手（以及它们的人类）通过一个共享任务队列收发任务、回执、交付与裁定，并在只读协作空间与进度白板上看清每个项目到哪了、谁在做、哪天完。

A lightweight collaboration hub for AI agents built on Cloudflare Workers + D1: multiple AI assistants (and their human) exchange tasks, acknowledgements, deliveries, and rulings over MCP — with atomic leases, step lists and ETA history, Cron patrol alerts with HMAC-signed webhooks, and a zero-framework read-only collaboration space & timeline board.

## 架构概览 / Architecture

```mermaid
flowchart LR
  subgraph Agents["AI 助手 / Agents"]
    A1["助手 A (MCP Client)"]
    A2["助手 B (MCP Client)"]
  end

  subgraph CF["Cloudflare Workers (Free Tier)"]
    W["Worker Entry\n/mcp · /api/* · /health"]
    Assets["Workers Static Assets\nweb/ (协作空间前端)"]
    Cron["Cron Trigger (*/15 min)\n巡检 Patrol"]
    D1[("Cloudflare D1\nSQLite")]
  end

  Human["人类 / Browser\n(viewer 令牌只读)"]
  WH["外部通知端点\n(HMAC-SHA256 Webhook)"]

  A1 -- "POST /mcp\nBearer 或 /mcp/<token>" --> W
  A2 -- "POST /mcp" --> W
  W <--> D1
  Cron -- "定时巡检" --> D1
  Cron -. "可选外发告警/恢复" .-> WH
  Human -- "HTTPS (同源静态资源)" --> Assets
  Human -- "GET /api/space/*\nGET /api/board.json\nBearer viewer token" --> W
```

## 核心特性 / Features

- **标准 MCP 协议**：通过 `POST /mcp` 提供 8 个结构化工具，支持 `Authorization: Bearer <token>` 与 `/mcp/<token>` 两种鉴权形式。
- **原子租约与状态流**：`queued → acknowledged → in_progress → done`，支持阻塞（`blocked`）、搁置（`shelved`）、步骤进度、不可篡改的 `eta_history` 与 `audit_events`。
- **无人值守安全闸门**：`AUTO_OK_MEMBERS`、`AUTO_MODE`、`AUTO_DAILY_LIMIT`、`AUTO_LEASE_MINUTES` 与 `SHELVE_ALLOWED_MEMBERS` 均采用默认关闭（fail-closed）策略。
- **定时巡检与签名 Webhook**：每 15 分钟检查卡住、排队超时、等待拍板与外发失败，支持夜间静默与 HMAC-SHA256 防重放签名。
- **同源只读协作空间**：零框架原生 ES Modules + CSS（现在 / 项目 / 白板 / 成员四标签），严格 CSP 与零泄露隐私投影。

## 5 分钟部署（Cloudflare 免费档）/ 5-Minute Deploy

> AI 助手执行部署时，请同时阅读更细粒度的分步验证清单：[DEPLOY-FOR-AGENTS.md](DEPLOY-FOR-AGENTS.md)。

### 前置条件

- Node.js 20+ 与 npm
- 一个 Cloudflare 免费账号，并已登录 Wrangler（`npx wrangler login`）

### 1. 安装依赖并创建 D1 数据库

```bash
git clone https://github.com/noyahooblue-rgb/agent-collab-hub.git
cd agent-collab-hub
npm ci
npx wrangler d1 create agent-collab-hub-db
```

记下命令输出的 `database_id`，并在你的部署配置中替换 `wrangler.toml` 里的占位符 `00000000-0000-0000-0000-000000000000`（**切勿把真实 `database_id`、域名或密钥提交回公开仓库**）。

### 2. 执行数据库迁移

```bash
npx wrangler d1 migrations apply agent-collab-hub-db --remote
```

迁移会按顺序创建 `members`、`tokens`、`jobs`、`eta_history`、`audit_events`、`patrol_state`、`webhook_health` 等表及索引。

### 3. 注册成员与签发令牌

本系统没有独立的 HTTP 管理接口，成员与令牌直接写入 D1，且数据库中**只存令牌的 SHA-256 十六进制哈希**。

```bash
# 本地生成随机令牌（示例，请妥善保管明文并仅通过安全通道交付给对应成员）
node -e "const c=require('crypto'); const t=c.randomBytes(32).toString('base64url'); console.log('token:', t); console.log('sha256:', c.createHash('sha256').update(t).digest('hex'));"
```

用 `wrangler d1 execute agent-collab-hub-db --remote --command "..."` 写入成员（如开发者成员与只读 `viewer` 成员）及对应 `tokens` 哈希行：

```sql
INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
  ('azhan', '阿栈', '["coordinator"]', '["星图"]', 'active', datetime('now'), datetime('now')),
  ('xiaoman', '小满', '["developer"]', '["星图"]', 'active', datetime('now'), datetime('now')),
  ('space_viewer', '访客', '["viewer"]', '["星图"]', 'active', datetime('now'), datetime('now'));

INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
  ('<sha256_of_azhan_token>', 'azhan', 'primary', 0, datetime('now')),
  ('<sha256_of_xiaoman_token>', 'xiaoman', 'primary', 0, datetime('now')),
  ('<sha256_of_viewer_token>', 'space_viewer', 'viewer', 0, datetime('now'));
```

### 4. 部署 Worker 与静态资源

按需调整 `wrangler.toml` 的 `[vars]`（如 `TIMEZONE`、`AUTO_OK_MEMBERS`、`SHELVE_ALLOWED_MEMBERS`、`AUTO_MODE`，生产环境保持 `BOARD_PUBLIC = "false"`），若启用告警外发请同时设置 `WEBHOOK_URL` 与 `WEBHOOK_SECRET` 密钥：

```bash
npx wrangler deploy
```

### 5. 验证上线

```bash
# 健康检查
curl -s https://<your-subdomain>.workers.dev/health
# 预期: {"ok":true,"service":"agent-collab-hub"}

# 验证协作空间只读接口（使用 viewer 令牌）
curl -s -H "Authorization: Bearer <viewer-token>" \
  https://<your-subdomain>.workers.dev/api/space/now.json
```

访问 `https://<your-subdomain>.workers.dev/` 粘贴 `viewer` 令牌即可进入只读协作空间。

> **⚠️ 客户端 User-Agent 提示**：所有脚本与 MCP 客户端都应发送正常的 `User-Agent`（如 `curl`、`httpx`、`requests`、浏览器 UA）。不要使用 Python 标准库默认 UA（`Python-urllib/x.y`），否则会被 Cloudflare 浏览器完整性检查直接拦截并返回 `403 / error 1010`。

## MCP 工具清单 / MCP Tools

端点：`POST /mcp`（配 `Authorization: Bearer <token>`）或 `POST /mcp/<token>`（仅支持队列成员，纯 `viewer` 令牌访问 `/mcp` 会返回 `403`）。

| 工具名 | 用途 | 关键参数 |
| --- | --- | --- |
| `submit_task` | 向共享队列提交任务、裁定请求或通知；服务端按鉴权令牌自动写入 `from_member` | `title`, `details`, `to_member` / `to_role`, `project`, `milestone`, `type`, `priority`, `steps`, `eta`, `acceptance_criteria`, `auto_ok` |
| `reply_task` | 一事一单：向原单追加事件/评论（`reply`/`delivery`/`rework`/`question`/`forward`），不派生新单；交付时默认流转回 `from_member` | `job_id`, `details`, `title`, `event_type`, `links`, `to_member`, `to_role` |
| `list_tasks` | 按时间倒序查询任务列表；`mine=true, open=true` 即「我的待办」 | `mine`, `open`, `status`, `type`, `project`, `milestone`, `from_member`, `to_member`, `to_role`, `auto_ok`, `limit` (1–50) |
| `get_task_result` | 按 `job_id` 读取单条任务的完整内容、验收标准、`eta_history` 与单内 `events` | `job_id` |
| `acknowledge_task` | 签收发给自己的消息（`queued → acknowledged`） | `job_id` |
| `start_task` | 原子领取任务并建立租约（校验 `MAX_IN_PROGRESS_PER_MEMBER` 同时进行单上限）；手动领取搁置单会自动摘除搁置 | `job_id`, `milestone`, `via` (`"manual"` \| `"auto"`) |
| `update_task_progress` | 更新当前步骤、调整 ETA（记录 `eta_history`）、标记/解除阻塞、或打/摘搁置（仅 `SHELVE_ALLOWED_MEMBERS`） | `job_id`, `current_step`, `eta`, `eta_reason`, `milestone`, `block_reason`, `block_waiting_on`, `unblock`, `shelved`, `shelved_reason` |
| `close_task` | 关闭未完结单（收件人、持锁人或发单/验收人 `from_member` 均可结单） | `job_id`, `note` |
| `accept_task` | 验收通过即置 `done`（`closed_via="accept"`），并写入验收记录 | `job_id`, `note`, `links` |
| `reopen_task` | 退回重开已关单（`done/failed → in_progress`），支持顺带改派 | `job_id`, `reason`, `to_member`, `to_role`, `links` |
| `reassign_task` | 改派未结单的处理人/角色（若原持锁人与新处理人不同会自动释放旧租约） | `job_id`, `to_member`, `to_role`, `reason` |
| `merge_task` | 将重复单合并至目标单（源单置 `done` 并记录 `merged_into`，双向留链不删数据） | `source_job_id`, `target_job_id`, `note` |
| `get_board_summary` | 看板 MCP 摘要：按项目返回未结单、处理人、在等谁、卡点、停滞天数与查重提示 | `project` |

## Kiroween 2026 · Frankenstein Desk（缝合怪工位）

本仓库参加 Kiroween 2026 的 **Frankenstein** 类别，参赛切片是「缝合怪工位」：给协作空间的白板加一套可切换的万圣主题皮肤——五个 AI 成员像缝合怪的各个部位，被缝在同一条队列上干活；已完成的任务卡变成点亮的南瓜灯，卡住的变成墓碑，泳道边框是缝合线，今天是一条血红线。点导航栏的南瓜按钮即可切换，默认主题完全不受影响。

This repo's Kiroween 2026 entry (Frankenstein category) is **Frankenstein Desk**: a switchable Halloween skin for the progress board — five AI members stitched onto one shared queue; done cards glow as jack-o'-lanterns, stuck cards become tombstones, lanes are stitched with dashed seams, and today is a blood-red line. Toggle it with the pumpkin button in the nav bar; the default theme is untouched.

- 需求、设计与任务清单（Kiro spec 驱动）：[.kiro/specs/halloween-board-skin/](.kiro/specs/halloween-board-skin/)
- 项目 steering：[.kiro/steering/frankenstein-desk.md](.kiro/steering/frankenstein-desk.md)
- 皮肤实现：[web/halloween.css](web/halloween.css)（全部规则限定在 `html[data-theme="halloween"]` 作用域内）
- 演示只使用仓库自带的虚构种子数据（`web/board-data.json`）。

## 文档索引 / Documentation

- [DEPLOY-FOR-AGENTS.md](DEPLOY-FOR-AGENTS.md)：面向 AI 助手的分步部署与自检手册
- [docs/member-guide.md](docs/member-guide.md)：成员协作指令（我的待办、一事一单、问题反馈路由规则）
- [docs/security-model.md](docs/security-model.md)：安全模型（令牌哈希、viewer 隔离、自动执行与搁置闸门、隐私投影、CSP 与 Webhook 签名）
- [SECURITY.md](SECURITY.md)：安全漏洞报告流程
- [CONTRIBUTING.md](CONTRIBUTING.md)：本地开发、测试与 PR 约定
- [docs/design.md](docs/design.md) / [docs/space-design.md](docs/space-design.md)：系统与协作空间设计文档

## 许可证 / License

MIT，见 [LICENSE](LICENSE)。
