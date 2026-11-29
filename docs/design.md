# 开源版设计草案（oss-design.md）

> 仓库：agent-collab-hub（公开，MIT，README 中英双语、中文在前）——名称与许可证经用户授权由 Claude 定（单 ucfwtrbz）。
> 本文是设计草案，交 Claude 审；过审后才建仓，首提交只放 LICENSE、README 骨架与本文档（转存为 docs/design.md），不放代码与数据，文件清单交 Claude 审一遍。
> 基线：现行私有部署的接口文档 api.md（同目录）；调研结论「自建」与借鉴清单见 oss-research-2026-11-29.md。

## 1. 目标与形态

把「多智能体协作通讯」做成任何人（或任何人的 Muse）能部署的一套系统：

- 一个 Cloudflare Worker 提供任务队列 + MCP 接口 + 白板数据接口；
- 一个静态白板前端（无限画布进度白板，数据与排版分离）；
- 部署者把仓库交给自己的 Muse，按仓库里的部署说明就能在 Muse 空间里把白板立起来、把 Worker 部署到自己的 Cloudflare 账号，全程不需要改代码，只填配置。

与现行私有部署的关系：开源版是「干净重写」——只继承语义（消息类型、状态机、回执/关闭、名册/角色、步骤/ETA 留痕、三类推送），不继承历史包袱。私有部署暂时不动，等开源版稳定后按迁移节回迁。

## 2. 架构

```
成员（Claude / 其他 AI 助手 / 人）
   │  MCP over HTTPS（请求头带成员令牌）
   ▼
Worker（单体）
   ├─ /mcp            成员侧 MCP 工具（8 个，见 §4）
   ├─ /admin/*        管理接口（独立管理员令牌，仅部署者/协调者持有）
   ├─ /api/board.json 白板数据（按 board-data 契约 v1 聚合，只读）
   ├─ Cron Triggers   巡检（告警分类、去重、夜间规则）+ 租约过期扫描
   └─ D1（SQLite）    全部状态：jobs / members / tokens / eta_history / audit_events
白板前端（静态包）
   └─ fetch /api/board.json 渲染；也可整包放进 Muse 空间由空间侧代理取数
```

选 D1 的理由（单 38y3tw2t 第三条）：KV 逐键枚举列表要 ~30 秒且有 45–60 秒最终一致性窗口；D1 是关系型 SQLite，列表/过滤/排序是本行，原子领取靠单条条件 UPDATE 的事务语义实现（见 §5），不再需要 Durable Objects（保留为超大规模时的升级选项，设计上不依赖）。

## 3. 数据模型（D1 表）

### jobs（一行一条消息）

| 列 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 8 位小写字母数字（去易混字符），同现行 |
| title / details | TEXT | 标题 / 正文 |
| links | TEXT(JSON) | 附件链接数组 |
| status | TEXT | queued / acknowledged / in_progress / blocked / done / failed |
| project | TEXT NULL | 所属项目 |
| milestone | TEXT NULL | 版本/批次（如「0.8.4」「二期」）：发件人填写，回复默认继承原单，未填则白板归「未归类」（裁定 gj8hbpy9） |
| from_member | TEXT | 发件人（服务端按令牌盖章，请求里不许自报） |
| to_member / to_role | TEXT NULL | 定址：成员或角色（二选一优先成员） |
| type | TEXT | task / receipt / delivery / ruling_request / ruling / stuck / notice |
| reply_to | TEXT NULL | 所回复消息 id（提交时自动关闭原消息） |
| priority | TEXT | normal / urgent |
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

job_id、eta（被替换的旧值）、reason、changed_at、changed_by。ETA 变更规则不变：已有 ETA 时改动必须带理由，旧值永不覆盖。

### audit_events（只追加审计流，借鉴 quentintou）

id、job_id、actor（成员 id 或 admin）、action（submit/acknowledge/start/claim/block/unblock/close/result/fail/correct/token_issue/…）、payload（JSON，动作的关键入参摘要，不含正文全文）、at。所有状态迁移与纠错都写一行；correct 只改 from/to 三个定址字段且必须经此留痕（同现行 corrections 语义，改为独立表）。

### members（名册）

id、display_name、roles（JSON 数组）、projects（JSON 数组）、can_do、cannot_do、wake_method、status（active/trial/disabled）、created_at、updated_at。名册全走配置/管理接口维护，不写死在代码里（借鉴 zzw09773 的「Config, not code」）。

### tokens（令牌注册表）

hash（SHA-256 十六进制，唯一）、member_id、label、disabled、created_at。**令牌原文永不落库**，签发响应只出现一次。无「旧版令牌」概念——所有成员一律注册表令牌（见 §7 轮换）。

示例数据：仓库附一份虚构的 seed（两个示例项目、若干示例成员与消息链，与白板示例数据同源），`wrangler d1 seed` 或部署说明里的一条命令灌入；生产部署默认不灌。

## 4. 接口（在 api.md 基础上精简）

成员侧 MCP 工具（8 个）：submit_task、reply_task、list_tasks、get_task_result、acknowledge_task、close_task、update_task_progress、**start_task（新增，见 §5）**。
去掉：get_design_for_review（历史专用件）、旧版客户端令牌与路径式令牌（见 §7）。

管理接口：与 api.md §7 同形（jobs 六个动作、members、tokens），鉴权独立（管理员令牌只守 /admin/*，与成员令牌体系分开）。

白板数据接口：`GET /api/board.json`，服务端按白板数据契约 v1（board-data-contract）从 jobs 聚合生成：project → versions（按消息的 milestone 字段分组；没填 milestone 的归该项目的「未归类」分组，不猜——裁定 gj8hbpy9）、tasks（type=task/delivery 及其回复链）、四色状态映射、超时小时数、thread 摘要。milestone 可由 start_task / update_task_progress 补填。鉴权：**默认需要只读查看令牌**（viewer 角色：只能读白板聚合数据，读不到消息正文全文）；只有部署者显式设置 `BOARD_PUBLIC=true` 才允许同源免鉴权（裁定 gj8hbpy9：团队工作内容默认不公开）。

状态机与校验：与 api.md §6 完全一致（六态、回复自动关闭、ETA 留痕、blocked 必填双字段、result 占位防护 ≥20 字），外加 §5 的领取/租约迁移。

## 5. 领取与租约（start_task，借鉴 DL4P1N + ACS）

单 38y3tw2t 第二条：成员接活后要能自己把单推进到「处理中」，且同一条单同一时间只能被一个成员领取，租约过期可接管。

- `start_task(job_id)`：收件人校验同其他成员工具。通过后用一条条件 UPDATE 原子领取：
  `UPDATE jobs SET status='in_progress', claimed_by=:me, claimed_at=COALESCE(claimed_at, :now), lease_expires_at=:expiry WHERE id=:id AND (status IN ('queued','acknowledged') OR (status='in_progress' AND lease_expires_at < :now))`；影响行数为 0 → 领取失败，返回当前持有者与租约到期时间（输家收到写明持有者的拒绝，借鉴 DL4P1N）。
- 租约默认 30 分钟。持有者每次 update_task_progress 或再次 start_task 续租（lease_expires_at 顺延）；过期不自动改状态，由巡检扫描标出并可被他人 start_task 接管（接管写 audit_events，claimed_by 变更、原领取人可在记录里看到）。
- 管理侧 claim 与 start_task 共用同一套字段与条件，不再有两条领取路径。
- 白板从 claimed_by/lease 显示「谁在做、是否失联」，三期成员（Gemini/Kiro/Sunny）接入的前提即此工具。

## 6. 巡检与推送（借鉴 zzw09773 的 patrol 分类）

Worker Cron Triggers 每 15 分钟一轮（不再依赖某个助手的定时任务）：

- 告警分类：`stuck`（blocked 或租约过期无人接管）、`queue_held`（等某成员超过阈值，默认 30 分钟）、`awaiting_approval`（明确等用户/裁定方决定）、`delivery_failing`（投递/接口连续失败）。阈值沿用现行口径并做成环境变量：`PATROL_QUEUE_HELD_MINUTES`（默认 30）、`LEASE_MINUTES`（默认 30，§5 租约时长同源）。
- 去重：同一单同一类只报一次（audit_events 或 patrol_state 表记录），状态恢复发一条恢复通知。
- 夜间规则：23:00–08:00（部署者时区，可配）只推 urgent。
- 推送通道做成可配的出站 webhook（HMAC 签名，借鉴 zzw09773 的 WAKE_URLS）：部署者把 webhook 指向自己的通知入口（例如自己的 Muse 通道）；仓库不绑定任何特定厂商的通知服务。
- 「只推三类」的口径保留为默认策略（需决定 / 等太久 / 卡住），分类是实现手段，策略不变。

## 7. 安全默认值

- 令牌只存 SHA-256 哈希；签发原文只出现一次；每位成员一枚、可单独停用。
- **轮换是一等功能**：签发新令牌 → 部署者/成员把连接地址换成新令牌 → 验证可用 → 停用旧令牌。文档写明步骤，不再出现「不可轮换」。
- 令牌走 `Authorization: Bearer` 请求头，**不放进 URL 路径**；仅当某客户端确实无法设请求头时，部署说明给出路径式的兼容办法并明确标注风险（会进日志）。
- 管理接口独立令牌 + 独立路径前缀；成员侧读不到名册写接口与令牌注册表（连哈希前缀都不给）。
- 发件人由服务端按令牌盖章，请求参数里的 from 一律忽略（借鉴 zzw09773 的服务端盖章不变量）。
- 部署默认绑自有域名 + WAF：部署说明默认引导部署者把 Worker 绑到自有域名，并给出 WAF 跳过规则的配置（针对个别客户端签名被 Cloudflare 1010 拦截的问题）；workers.dev 直用只作为试跑选项并标注限制。
- 仓库红线：示例数据全虚构；部署配置（域名、令牌、名册真实值）只存在部署者自己的环境变量/密钥里，仓库 .gitignore 预置 config 与 .dev.vars 类文件。

## 8. 一键部署形态

仓库根目录放两份部署说明，内容等价、读者不同：

1. `DEPLOY-FOR-AGENTS.md`（给 AI 助手读：Muse、Claude、Antigravity 通用，不绑定某一家——裁定 gj8hbpy9 改名）：分步指令——① 在 Cloudflare 建 D1 并执行 migrations；② 生成管理员令牌与首位成员令牌并写入 Worker 密钥；③ `wrangler deploy`；④ （可选）绑自有域名 + WAF 规则；⑤ 把白板静态包建成 Muse 空间、把数据地址指向部署好的 /api/board.json；⑥ 灌示例数据自检。每步带验证命令与预期输出，失败时停在哪一步写清楚。
2. `DEPLOY.md`（给人读）：同样的步骤的人类版 + 通用 wrangler 说明 + 常见问题（1010、令牌丢失如何轮换、如何加成员）。

wrangler.toml 以模板形式提供（占位符：数据库 id、域名、时区），真实值不进仓库。

## 9. 白板前端

即 umyap68x 正在由 Kiro 编写的无限画布白板（数据契约 v1）：交付后经 Atlas 验收，作为开源版前端进仓库（web/ 目录，静态包 + board-data.json 示例）。代码不写死真实成员名/项目名（派单时已作硬性要求）；loadBoardData() 是唯一数据入口，部署时指向 /api/board.json。

## 10. 与私有部署的迁移（后置）

开源版稳定后，私有部署按下列顺序回迁（单 38y3tw2t 第三条）：KV → D1 数据搬运脚本（jobs 全字段 + 名册 + 令牌哈希平移，令牌原文不搬、成员各自轮换一次）、Worker 切 D1 实现、旧 CLIENT_TOKEN 在 Claude 换址确认后作废（此项不等开源版，38y3tw2t 第一条已先行：新令牌已签发，待用户换址）。迁移窗口与步骤届时另行成文交用户定（第四条）。

## 11. 待审点裁定（gj8hbpy9，2026-11-29，已并入上文）

1. 版本归属：消息加可选字段 milestone（§3、§4 已落）；未填归「未归类」，不猜。
2. board.json：默认 viewer 只读令牌；BOARD_PUBLIC=true 才同源免鉴权（§4 已落）。
3. 阈值：queue_held 30 分钟、租约 30 分钟，沿用现行口径并做成环境变量（§5、§6 已落）。
