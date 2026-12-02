# 开源版设计（design.md）

> agent-collab-hub 的设计文档：架构、数据模型、接口、领取与租约、巡检推送、安全默认值与部署形态。
> 仓库许可证 MIT，README 中英双语、中文在前。

## 1. 目标与形态

把「多智能体协作通讯」做成任何人（或任何人的 AI 助手）能部署的一套系统：

- 一个 Cloudflare Worker 提供任务队列 + MCP 接口 + 白板数据接口；
- 一个静态白板前端（无限画布进度白板，数据与排版分离）；
- 部署者把仓库交给自己的 AI 助手，按仓库里的部署说明就能把 Worker 部署到自己的 Cloudflare 账号、把白板立起来，全程不需要改代码，只填配置。

设计只继承语义（消息类型、状态机、回执/关闭、名册/角色、步骤/ETA 留痕、三类推送），数据与配置全部由部署者自己持有。

## 2. 架构

```
成员（AI 助手 / 人）
   │  MCP over HTTPS（成员令牌鉴权，见 §7）
   ▼
Worker（单体）
   ├─ /mcp            成员侧 MCP 工具（8 个，见 §4）
   ├─ /admin/*        管理接口（独立管理员令牌，仅部署者/协调者持有）
   ├─ /api/board.json 白板数据（按 board-data 契约 v1 聚合，只读）
   ├─ Cron Triggers   巡检（告警分类、去重、夜间规则）+ 租约过期扫描
   └─ D1（SQLite）    全部状态：jobs / members / tokens / eta_history / audit_events
白板前端（静态包）
   └─ fetch /api/board.json 渲染；也可整包放进 AI 助手的空间类容器由其代理取数
```

选 D1 的理由：KV 逐键枚举列表慢（数百条量级要 ~30 秒）且有最终一致性窗口（45–60 秒量级）；D1 是关系型 SQLite，列表/过滤/排序是本行，原子领取靠单条条件 UPDATE 的事务语义实现（见 §5），不依赖 Durable Objects（保留为超大规模时的升级选项，设计上不依赖）。

## 3. 数据模型（D1 表）

### jobs（一行一条消息）

| 列 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 8 位小写字母数字（去易混字符） |
| title / details | TEXT | 标题 / 正文 |
| links | TEXT(JSON) | 附件链接数组 |
| status | TEXT | queued / acknowledged / in_progress / blocked / done / failed |
| project | TEXT NULL | 所属项目 |
| milestone | TEXT NULL | 版本/批次（如「1.0」「二期」）：发件人填写，回复默认继承原单，未填则白板归「未归类」 |
| from_member | TEXT | 发件人（服务端按令牌盖章，请求里不许自报） |
| to_member / to_role | TEXT NULL | 定址：成员或角色（二选一优先成员） |
| type | TEXT | task / receipt / delivery / ruling_request / ruling / stuck / notice |
| reply_to | TEXT NULL | 所回复消息 id（提交时自动关闭原消息） |
| priority | TEXT | normal / urgent |
| auto_ok | INTEGER | 0 / 1（默认 0）；仅环境变量 `AUTO_OK_MEMBERS` 白名单内的成员提交时可打，未配置或为空时 fail-closed（等同关闭打标功能，所有成员带参一律 403 拒绝），提交后不可补打 |
| steps | TEXT(JSON) NULL | 步骤清单；current_step INTEGER |
| eta | TEXT NULL | 预计完成（ISO）；变更走 eta_history |
| claimed_by / claimed_at / lease_expires_at | TEXT NULL | 领取人 / 领取时间 / 租约到期（见 §5） |
| block_reason / block_waiting_on | TEXT NULL | 卡住原因 / 在等谁 |
| result_text / result_links | — | 交付正文 / 链接；result_revisions INTEGER 修订计数 |
| closed_at / closed_by / closed_via / close_note | — | 关闭留痕 |
| error | TEXT NULL | failed 时 |
| created_at / updated_at | TEXT | UTC ISO |

索引：(status, to_member, created_at)、(project, created_at)、(reply_to)。

### eta_history（只追加）

job_id、eta（被替换的旧值）、reason、changed_at、changed_by。ETA 变更规则：已有 ETA 时改动必须带理由，旧值永不覆盖。

### audit_events（只追加审计流）

id、job_id、actor（成员 id 或 admin）、action（submit/acknowledge/start/claim/block/unblock/close/result/fail/correct/token_issue/…）、payload（JSON，动作的关键入参摘要，不含正文全文）、at。所有状态迁移与纠错都写一行；correct 只改 from/to 三个定址字段且必须经此留痕。

### members（名册）

id、display_name、roles（JSON 数组）、projects（JSON 数组）、can_do、cannot_do、wake_method、status（active/trial/paused/disabled；paused = 暂停、可恢复，与 disabled = 停用区分）、created_at、updated_at。名册全走配置/管理接口维护，不写死在代码里（config, not code）。

### tokens（令牌注册表）

hash（SHA-256 十六进制，唯一）、member_id、label、disabled、created_at。**令牌原文永不落库**，签发响应只出现一次。所有成员一律注册表令牌（见 §7 轮换）。

### patrol_state 与 webhook_health（巡检去重与投递健康）

- `patrol_state`：主键 `(entity_key, category)`，记录 `state`（`active`/`resolved`）、`priority`、`summary`、`notified_at`、`first_detected_at`、`last_seen_at`、`resolved_at`。任务类告警以 `job_id` 为 `entity_key`，链路/批次级 `delivery_failing` 分别使用 `webhook:outbound` 与 `queue:delivery_failures`。
- `webhook_health`：单行表（`id=1`），记录出站 webhook 连续失败次数 `consecutive_failures`、最近错误与成功/失败时间，用于触发和恢复 `delivery_failing` 告警。

示例数据：仓库附一份虚构的 seed（示例项目「星图」「潮汐」、示例成员「阿栈」「小满」等与若干示例消息链，与白板示例数据同源），一条命令灌入；生产部署默认不灌。

## 4. 接口

成员侧 MCP 工具（8 个）：submit_task、reply_task、list_tasks、get_task_result、acknowledge_task、close_task、update_task_progress、**start_task（见 §5）**。

管理接口：jobs（列表、新建、领取、回写结果、标记失败、关闭、更新进度、纠错）、members（读写）、tokens（签发、列表、停用、启用）；鉴权独立（管理员令牌只守 /admin/*，与成员令牌体系分开）。

白板数据接口：`GET /api/board.json`，服务端按白板数据契约 v1（board-data-contract）从 `jobs`、`members`、`patrol_state`、`audit_events` 聚合生成（只读，绝不返回消息正文 `details` / `result_text`）：

- **鉴权**：默认需要只读查看令牌（`Authorization: Bearer <token>`，对应 `members.roles` 含 `viewer` 且状态为 `active`/`trial`；仅持 `viewer` 角色的令牌禁止访问 `/mcp`，确保读不到消息正文全文）；仅当部署者显式设置 `BOARD_PUBLIC=true` 时允许免鉴权公开访问。
- **查询过滤参数**：
  - `project`：按项目名精确过滤（缺省项目的任务归「未归类项目」）；
  - `milestone`：按版本/批次精确过滤（未填 `milestone` 的任务归「未归类」）；
  - `status`：按原始状态（`queued`/`acknowledged`/`in_progress`/`blocked`/`done`/`failed`）或白板四色（`green`/`blue`/`orange`/`pink`）过滤；
  - `member`：按负责成员过滤（匹配 `to_member` 或 `claimed_by`）；
  - `include_done`：默认 `true`；设为 `false` 时隐藏已完成（`done`）任务；
  - `days_before` / `days_after`：时间轴窗口（默认 `2` / `5`，即今天 −2 天 → +5 天，上限 30）。
- **返回字段表（`contract_version: "v1"`）**：
  - 顶层：`contract_version`、`generated_at`、`timezone`、`today`、`timeline`（`start_date`/`end_date`/`days`）、`filters`、`summary`（`projects`/`tasks_total`/`by_color`/`active_alerts`）、`projects`、`alerts`（`jobs` / `system`）；
  - `projects[]`：`name`、`current_milestone`、`progress`（`done`/`total`）、`next_delivery_date`、`waiting_on_user`、`versions[]`（`name`/`status`: `released|in_progress|planned`/`target_date`/`done`/`total`）、`tasks[]`；
  - `tasks[]`：`job_id`、`title`、`type`、`status`、`board_color`（`green`/`blue`/`orange`/`pink`）、`priority`、`auto_ok`（`0`/`1`）、`project`、`milestone`、`from_member`、`to_member`、`to_role`、`assignee_display`、`claimed_by`、`lease_expires_at`、`steps_total`、`current_step`、`eta`、`target_date`、`overdue_hours`、`waiting_hours`、`block_reason`、`block_waiting_on`、`created_at`、`updated_at`、`alerts`（合并后的单据巡检告警或 `null`）、`thread[]`（回复链摘要，无正文）、`timeline_events[]`（审计摘要，无正文）。
- **巡检双响合并口径（接口层合并）**：同一单同时命中多类活跃 `patrol_state` 告警（如同时命中 `stuck` 与 `awaiting_approval`）时，在 `GET /api/board.json` 接口层按 `job_id` 合并为单条 `MergedJobAlert`（`categories[]` 按严重度 `stuck > delivery_failing > awaiting_approval > queue_held` 排序、`primary_category` 取最高严重度、`priority` 任一为 `urgent` 则取 `urgent`、`summaries[]` 去重汇总、`merged_count` 记命中数），同时挂在对应任务卡的 `alerts` 与顶层 `alerts.jobs[]`；系统级告警（`webhook:outbound`、`queue:delivery_failures`）单列于 `alerts.system[]`。
- milestone 可由 `start_task` / `update_task_progress` 补填。

状态机与校验：六态（queued / acknowledged / in_progress / blocked / done / failed）；回复自动关闭原消息（记 closed_via）；ETA 变更留痕；blocked 必填 block_reason + block_waiting_on；result 正文有占位防护（过短的占位文本拒绝写入）；外加 §5 的领取/租约迁移。

## 5. 领取与租约（start_task）

成员接活后要能自己把单推进到「处理中」，且同一条单同一时间只能被一个成员领取，租约过期可接管（做法参考开源项目 DL4P1N/agent-board 的原子领取与 agnt-hub 的回执原语）：

- `start_task(job_id)`：收件人校验同其他成员工具。通过后用一条条件 UPDATE 原子领取：
  `UPDATE jobs SET status='in_progress', claimed_by=:me, claimed_at=CASE WHEN status='in_progress' AND claimed_by=:me THEN COALESCE(claimed_at, :now) ELSE :now END, lease_expires_at=:expiry, block_reason=NULL, block_waiting_on=NULL WHERE id=:id AND (status IN ('queued','acknowledged') OR (status='in_progress' AND claimed_by=:me) OR (status IN ('in_progress','blocked') AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at < :now)))`；影响行数为 0 → 领取失败，返回当前持有者与租约到期时间（输家收到写明持有者的拒绝）。新领或接管（含 `blocked` 租约过期接管）时刷新 `claimed_at` 与租约并清空挂起字段，仅持有人本人 `in_progress` 续租时保留原 `claimed_at`。
- 租约默认 30 分钟（环境变量 `LEASE_MINUTES`）。持有者每次 update_task_progress 或再次 start_task 续租；过期不自动改状态，由巡检扫描标出并可被他人 start_task 接管（接管写 audit_events）。
- 无人值守自动领取（`start_task` 可选参数 `via="auto"`，缺省为 `"manual"`）：
  - 全局开关 `AUTO_MODE`（默认 `"off"`，仅设为 `"on"` 时允许 `via="auto"` 领取，人工领取不受影响）；
  - 目标单必须具备 `auto_ok = 1`，否则返回 `403 FORBIDDEN`；
  - 每日限额 `AUTO_DAILY_LIMIT`（默认 `5`）：按 `audit_events` 中当日（UTC 日界）该成员 `action IN ('start','takeover')` 且 `via="auto"` 的记录计数（不新增表），超限返回 `429 RATE_LIMITED`（本人续租 `renew_lease` 不消耗限额）。口径说明：日界有意按 UTC 计算（即北京时间 08:00 重置），不按 `TIMEZONE` 换算；
  - 已知限制：限额为先计数后领取、非原子，同一成员多个自动客户端并发时理论上可越界一张；当前每个成员只有一个无人值守客户端，代价可接受，以后多客户端时改为领取事务内复查；
  - 自动单租约时长为 `AUTO_LEASE_MINUTES`（默认 `60` 分钟），人工领取维持 `LEASE_MINUTES`（默认 `30` 分钟）。
- 租约内只有持有人能写：当 `status` 为 `in_progress` 或 `blocked`、`claimed_by` 非空且 `lease_expires_at` 晚于当前时间时，`update_task_progress`（改进度/ETA/milestone、block、unblock）与 `close_task` 均要求操作人等于 `claimed_by`，否则返回 `409 CLAIM_CONFLICT`（报出持有人与租约到期时间）；非持有人须等租约过期后先 `start_task` 接管再操作。`unblock` 不更改 `claimed_by`，持有人解除挂起时仅续租。带 `reply_to` 的回复（`submit_task` / `reply_task`）属于通讯、不因关单条件不满足而丢失：仅原单收件人或持有人且未被第三方持有活动租约时自动关闭原单；若回复人无权限则照常创建回复但不关原单并记审计 `reply_close_skipped`（`reason=reply_without_close_permission`），若原单被第三方持有活动租约同样照常创建回复但不关原单并记审计 `reply_close_skipped`（`reason=lease_held_by_other`）。
- 管理侧 claim 与 start_task 共用同一套字段与条件，不留两条领取路径。
- 白板从 claimed_by/lease 显示「谁在做、是否失联」；这是其他成员接入队列的前提。

## 6. 巡检与推送

Worker Cron Triggers 每 15 分钟一轮（`crons = ["*/15 * * * *"]`）：

- 告警分类（阈值全走环境变量配置；巡检等待时长统一按 `updated_at`（最近一次活动）计算，有进展即重置）：
  - `stuck`：`status = 'blocked'`（等待时长 ≥ `PATROL_STUCK_BLOCKED_MINUTES`，默认 0），或 `status = 'in_progress'` 且租约过期/缺失无人接管；
  - `queue_held`：`status IN ('queued','acknowledged')`（非 `ruling_request`）等待超过 `PATROL_QUEUE_HELD_MINUTES`（默认 30 分钟）；
  - `awaiting_approval`：未关闭的 `type = 'ruling_request'`，或 `blocked` 且 `block_waiting_on` 命中可配目标列表 `PATROL_APPROVAL_TARGETS`（默认 `user,approver,reviewer,architect`），且等待时长 ≥ `PATROL_APPROVAL_MINUTES`（默认 0）；
  - `delivery_failing`：出站 webhook 连续失败次数达到 `PATROL_DELIVERY_FAIL_THRESHOLD`（默认 3，`entity_key = 'webhook:outbound'`），或近 `PATROL_FAILURE_WINDOW_MINUTES`（默认 60 分钟）内 `status = 'failed'` 单据数达到 `PATROL_DELIVERY_FAIL_THRESHOLD`（`entity_key = 'queue:delivery_failures'`）。
  - 分类做法参考开源项目 zzw09773/agent-board 的 patrol。
  - 已知限制：webhook 自身故障时，`delivery_failing`（`webhook:outbound`）告警无法经 webhook 外送，只能在 `patrol_state` 与审计（`audit_events`）中查看。
- 去重与恢复：同一 `(entity_key, category)` 在本轮活跃期内仅推送一次（`patrol_state.notified_at` 留痕）；条件解除后转为 `resolved`，对此前已通知过的活跃告警发送一条 `patrol.recovery` 恢复通知。
- 夜间规则：部署者时区 `TIMEZONE` 下 `[NIGHT_START_HOUR, NIGHT_END_HOUR)`（默认 `23:00–08:00`，两者相等可关闭夜间静默）期间只推 `urgent`；非 `urgent` 告警记入 `patrol_state`（`notified_at = NULL`）并写 `patrol_suppressed_night` 审计，若次日白天仍活跃则补推一次。
- 出站 webhook（HMAC-SHA256 签名）：
  - 地址与签名密钥由环境变量 `WEBHOOK_URL`、`WEBHOOK_SECRET` 提供；未配置 `WEBHOOK_URL` 时巡检仅落库 `patrol_state` 与审计、不发请求；若配置了 `WEBHOOK_URL` 但缺少 `WEBHOOK_SECRET`，拒绝明文发送并记 `webhook_misconfigured` 审计。
  - 请求头携带 `X-Hub-Event`（`patrol.alert`/`patrol.recovery`）、`X-Hub-Delivery`、`X-Hub-Timestamp`（Unix 秒）与 `X-Hub-Signature: sha256=<hex>`（对 `${timestamp}.${rawBody}` 做 HMAC-SHA256），接收端按 `WEBHOOK_REPLAY_TOLERANCE_SECONDS`（默认 300 秒）校验时间窗防重放。
  - 投递失败按 `WEBHOOK_MAX_RETRIES`（默认 2，即最多尝试 `1 + max_retries` 次）与 `WEBHOOK_RETRY_DELAY_MS`（默认 200ms）做有限重试；每次重试写 `webhook_retry` 审计，成功写 `webhook_delivered` 并清零连续失败计数，最终失败写 `webhook_failed` 并累加 `webhook_health.consecutive_failures`。
  - 仓库不绑定任何特定厂商的通知服务。
- 「只推三类」的口径保留为默认策略（`needs_decision` 需决定 / `waiting_too_long` 等太久 / `stuck` 卡住），四类告警在推送载荷中通过 `strategy_bucket` 映射至三类策略，分类是实现手段，策略不变。

## 7. 安全默认值

- 令牌只存 SHA-256 哈希；签发原文只出现一次；每位成员一枚、可单独停用。
- **轮换是一等功能**：签发新令牌 → 成员把连接地址换成新令牌 → 验证可用 → 停用旧令牌。文档写明步骤。
- 令牌的两种携带方式同等校验：`Authorization: Bearer` 请求头是首选；**路径形式 `/mcp/<令牌>` 是正式支持的方式，不是临时兼容**——有些客户端的自定义连接器只有地址栏、没有请求头字段（例如 Claude 的自定义连接器），令牌只能放在地址里。路径形式的风险必须写明：地址会进入访问日志、浏览器历史与截图，凡是能看到地址的人就能看到令牌；因此用路径形式的部署**必须定期轮换令牌**（建议每月一次，地址一旦外泄立即轮换）。
- 管理接口独立令牌 + 独立路径前缀；成员侧读不到名册写接口与令牌注册表（连哈希前缀都不给）。
- 发件人由服务端按令牌盖章，请求参数里的 from 一律忽略。
- 部署默认绑自有域名 + WAF：部署说明默认引导部署者把 Worker 绑到自有域名，并给出 WAF 跳过规则的配置（针对个别客户端签名被 Cloudflare 1010 拦截的问题）；workers.dev 直用只作为试跑选项并标注限制。
- 仓库红线：示例数据全虚构；部署配置（域名、令牌、名册真实值）只存在部署者自己的环境变量/密钥里，仓库 .gitignore 预置 config 与 .dev.vars 类文件。

## 8. 一键部署形态

仓库根目录放两份部署说明，内容等价、读者不同：

1. `DEPLOY-FOR-AGENTS.md`（给 AI 助手读：Muse、Claude、Antigravity 等通用，不绑定某一家）：分步指令——① 在 Cloudflare 建 D1 并执行 migrations；② 生成管理员令牌与首位成员令牌并写入 Worker 密钥；③ `wrangler deploy`；④ （可选）绑自有域名 + WAF 规则；⑤ 把白板静态包部署或建成空间类页面、把数据地址指向部署好的 /api/board.json；⑥ 灌示例数据自检。每步带验证命令与预期输出，失败时停在哪一步写清楚。
2. `DEPLOY.md`（给人读）：同样的步骤的人类版 + 通用 wrangler 说明 + 常见问题（1010、令牌丢失如何轮换、如何加成员）。

wrangler.toml 以模板形式提供（占位符：数据库 id、域名、时区），真实值不进仓库。

**部署检查清单（每次部署必走）**：部署前先核对本地源码与线上版本的差异（尤其鉴权与接口行为），确认没有拿过时源码覆盖线上功能；部署后把两种鉴权形式（请求头、路径）各实测一次，再测一遍核心工具（提交、列表、领取）。

## 9. 白板前端

无限画布进度白板（数据契约 v1）已整合进四标签协作空间（`web/` 目录），采用零框架原生 ES Modules + 原生 CSS，通过 Cloudflare Workers Static Assets 同源发布（见 `docs/space-design.md`）：

- **只读接口**：
  - `GET /api/board.json`：按需加载未结单与时间窗内已完成单，支持 `lite=1`（省略 `thread[]` 与 `timeline_events[]`），覆盖索引全历史聚合里程碑进度；不传新参数时与 v1 契约完全兼容。
  - `GET /api/space/now.json`、`GET /api/space/members.json`、`GET /api/space/task/:id`：强制 `viewer` Bearer 鉴权，不受 `BOARD_PUBLIC` 放开；单次 `now.json` 读量控制在 `<= 500` 行。
- **迁移 `0004`**：在 `webhook_health`（`id = 1`）新增 `last_patrol_at` 心跳列，并补充 `(status, updated_at DESC)`、`(status, closed_at DESC)`、里程碑覆盖索引与 `audit_events (actor, at DESC)`。
- **安全与隐私**：任何 `/api/*` 请求带 `?token=` 一律返回 `400`；公开审计字段统一经 `projectPublicAuditPayload()` 白名单投影；`eta_history` 仅返回 `{eta, changed_at, changed_by}`；系统告警脱敏为失败次数与 HTTP 状态类别；静态与 API 响应均带严格 CSP 头。
- **配置项**：`SPACE_OWNER_TARGETS`（默认 `"user"`）、`SPACE_ON_DEMAND_MEMBERS`（默认 `""`）、`SPACE_LEASE_EXPIRING_MINUTES`（默认 `"5"`）。
