# 协作空间重做 · 整体设计定稿 v0.2

本文档由设计稿 v0.1 与定稿补充（第 8 节）合并而成，冲突处以第 8 节为准。文中示例一律虚构。

## 0. 一句话

打开就知道：有没有事要我管、哪里卡住了、各项目走到哪。空间是“看”的地方，不是“干活”的地方；要动手，复制单号回到对话里叫人处理。

## 1. 三个本质问题

### 1.1 一打开 3 秒内看清什么（手机 390×844 第一屏不滚动装下前三条）

1. **等你**：需要用户本人拍板的事（数量 + 前 3 条标题）。没有就写“没有要你处理的事”。
2. **等你叫**：发给“按需成员”的单（这类成员不巡队列，要用户开口才处理），显示数量和最老一张等了多久。
3. **红灯**：卡住、超时、租约失联、推送故障。没有就一行绿字“一切正常”。
4. **往下**：各项目进度、今天完成了什么、谁在做什么。

顶部显示“数据时间：3 分钟前”，超过 20 分钟没刷新成功变黄条提醒。

### 1.2 最常做的事（按频率）

1. 看有没有要我管的 → 首页第一块
2. 看某件事到哪了、谁在做、哪天完 → 任务卡点开详情抽屉（步骤、ETA、回复链标题、经过）
3. 看项目整体进度 → 项目页：里程碑条 + 按状态分组任务
4. 把一张单交给某人 → 每张卡“复制单号 / 复制成一句话”（例：`请处理队列单 abcd1234：示例标题`）
5. 看成员在不在干活、是否失联 → 成员页
6. 看时间上的全局排布 → 白板页（画布 / 日程）

v1 刻意不做：在空间里写单、改状态、审批（只持只读查看令牌，不加第二套鉴权）。

### 1.3 手机

手机优先；底部 4 标签：现在 / 项目 / 白板 / 成员；点按区 ≥44px；详情用底部抽屉（桌面为右侧抽屉）；只有白板画布允许横向拖动；顶栏刷新按钮（≥44px）+ 前台每 60 秒自动刷新、后台停止 + `visibilitychange` 回前台立即刷新；跟随系统深浅色；首屏数据 4G 下 1 秒内。

## 2. 信息架构

- **登录页**（只出现一次：粘贴查看令牌）
- **主框架**（顶部数据时间 + 折叠筛选按钮 + 刷新 + 退出；底部四标签）
  - **现在**：等你 / 等你叫（按成员分组）/ 红灯（单据 + 系统）/ 项目快照（每项目一行）/ 今天（完成、到期）
  - **项目**：列表卡片 → 详情（里程碑胶囊条 → 任务按 红灯 / 等人 / 进行中 / 待开工 / 已完成(折叠) 分组）
  - **白板**：画布视图（桌面默认：时间轴 + 今天竖线 + 泳道 + 里程碑 + 任务卡）/ 日程视图（手机默认：按天纵向分组）
  - **成员**：状态、当前领着的单、租约状态、近 7 天完成数、最近活跃时间
  - **任务详情抽屉**（全站共用）：标题、状态、类型、项目/里程碑、负责人、步骤 n/m、ETA 与改期记录、卡住原因与在等谁、回复链（仅标题）、经过、告警、复制按钮
- **全局筛选**：项目、成员、类型（记在本机）；搜索：标题或单号，本地过滤。

## 3. 视觉与组件

状态四色沿用白板原型（已完成绿 / 进行中蓝 / 等人橙 / 超时卡住粉底红边），全站唯一一套状态色。组件包含 StatusDot、TaskCard（三行）、MilestonePill、ProjectRow、MemberCard、AlertRow、DetailSheet、EmptyState、StaleBanner、CopyButton、TabBar、FilterChips。时间按部署时区显示相对时间。前端采用零框架原生 ES Modules + 原生 CSS，无构建步骤，不引外部 CDN / 字体 / 统计脚本，前端产物 gzip ≤150KB。

## 4. 数据接口

- **`GET /api/board.json`**：复用并升级两处：
  - (a) 按需加载：只读未结单 + 时间窗内有活动的单，审计只取匹配根单的（避免每次全表扫 `jobs` 与 `audit_events` 耗尽 D1 免费读额度）；
  - (b) 新参数 `lite=1` 去掉每卡 `thread[]` 与 `timeline_events[]`。不传新参数时契约 v1 完全兼容。
- **`GET /api/space/now.json`**（首页）：`contract_version: "space-v1"`、`generated_at`、`timezone`、`today`（YYYY-MM-DD）、`waiting_on_owner[卡片摘要]`、`waiting_on_call[{member, display_name, count, oldest_waiting_hours, items}]`、`alerts{jobs, system}`（复用现有合并口径）、`projects[{name, current_milestone, progress, next_delivery_date, has_waiting_on_owner}]`、`today_summary{done[], due[]}`、`system{last_patrol_at, webhook_ok, auto_mode}`。
- **`GET /api/space/members.json`**：`id`、`display_name`、`roles`、`status`、`current_claims[{job_id, title, project, status, lease_expires_at, lease_state: ok|expiring|expired}]`、`done_7d`、`last_active_at`。不返回 `can_do` / `cannot_do` / `wake_method` / 令牌信息。
- **`GET /api/space/task/:id`**：单卡摘要 + `thread[]`（整棵回复树，仅标题）+ `events[]`（白名单投影）+ `eta_history[]`（仅 `{eta, changed_at, changed_by}`）。
- **卡片摘要字段**：`job_id`、`title`、`type`、`project`、`milestone`、`status`、`board_color`、`priority`、`assignee_display`、`from_member`、`to_member`、`claimed_by`、`current_step`、`steps_total`、`eta`、`overdue_hours`、`waiting_hours`、`block_reason`、`block_waiting_on`、`auto_ok`、`updated_at`。
- **配置驱动（不写死成员名）**：
  - `SPACE_OWNER_TARGETS`（默认 `user`）：未结单的 `block_waiting_on` 或 `to_member` 命中算“等你”。
  - `SPACE_ON_DEMAND_MEMBERS`（默认空）：按需成员名单，用于“等你叫”。
  - `SPACE_LEASE_EXPIRING_MINUTES`（默认 `5`）：租约剩余时间 ≤ 该值标为 `expiring`。
- **迁移 `0004`**：巡检每轮结束写单行心跳 `last_patrol_at` 到 `webhook_health`（`id = 1`），并补齐复合与覆盖索引；不新建表。
- **读量预算**：首页 `now.json` 单次请求 `meta.rows_read <= 500` 行。

## 5. 鉴权与隐私底线（不可商量）

1. `/api/space/*` 与 `board.json` 同：Bearer 查看令牌，只认 `viewer`；纯查看令牌进不了 `/mcp`。
2. 令牌永不进地址栏（不收 `?token=`、不收路径形式）；前端只存本机，有“退出并清除”；401/403 回登录页。
3. 生产不开 `BOARD_PUBLIC`；`/api/space/*` 不受 `BOARD_PUBLIC` 放开。
4. 任何接口不返回 `details`、`result_text`、`links`、`result_links`、`close_note`、`error`；审计 payload 统一经白名单字段投影输出。
5. 静态页与 Worker 同源发布（Workers Static Assets，免费），严格 CSP（仅同源脚本与请求）。
6. 不新增付费服务，只用现有 Worker + D1。
7. 示例数据全虚构；不出现真实 IP、凭据、人名。
8. 不删任何历史数据。

## 6. 与旧前端的关系

`web/` 目录重写为四标签协作空间，旧独立白板纳入“白板”页（保留四色与“时间轴 + 今天竖线 + 泳道”语义，并新增手机默认“日程”视图）。

## 7. 验收标准

- **功能**：390×844 首屏不滚动见“等你 / 等你叫 / 红灯”；除白板画布外无横向滚动；四标签、抽屉、筛选（含按类型筛选）、搜索、复制可用；白板两视图可切换；20 分钟未刷新出黄条提醒、后台不刷新；附虚构 seed 截图（手机 + 桌面、浅 + 深色）。
- **鉴权与隐私**：无/错/停用令牌 401，非 viewer / 暂停 viewer 403；`?token=` 一律 400；种子正文与敏感字段放唯一标记串，所有接口响应全文搜索为零；`members.json` 不含敏感字段；审计 payload 只含白名单；`eta_history` 不含 `reason`。
- **性能成本**：压入 ≥600 条历史已结单时 `now.json` `rows_read <= 500`；前端 gzip ≤150KB；无外部请求；`board.json` 不传新参数时 v1 回归全过。
- **工程**：`typecheck` 0 错误、全量测试全绿、静态资源与 API 均带严格 CSP 响应头。

## 8. 定稿补充 v0.2（边界与数据口径）

### 数据准确性
1. 根单判定统一为 `reply_to IS NULL`；窗内孤儿回复补取根单摘要后挂进 `thread[]`，不得自成顶层卡。
2. 里程碑胶囊与 `progress` 改由覆盖索引上的分组聚合生成（全历史），不随时间窗裁剪；`now.json` 的项目快照仅对活跃 `(project, milestone)` 走覆盖索引聚合，避免扫描全历史归档单。
3. 迁移 `0004` 补索引：`(status, updated_at DESC)`、`(status, closed_at DESC)`、里程碑聚合覆盖索引 `(reply_to, project, milestone, status, eta, closed_at, updated_at)`、`audit_events (actor, at DESC)`；SQL 谓词用显式 `status IN (...)`，不用 `!= 'done'`。
4. 空间相关 SQL 严禁 `SELECT *`，只列公开摘要字段。
5. 集成测试读 D1 `meta.rows_read`：压入 ≥600 条历史已结单时，`now.json` 单次 `<= 500` 行。
6. `last_patrol_at` 加列到 `webhook_health`（`id = 1`），不新建表。

### 隐私
7. 统一公开审计投影函数 `projectPublicAuditPayload()`，同时管 `board.json` 与 `task/:id`；`reason` 只放行安全枚举值，自由文本丢弃；`close_note`、`error`、`eta_reason` 一律剥离。
8. `eta_history[]` 只返回 `{eta, changed_at, changed_by}`，不返回 `reason`。`block_reason` 保留（“等你”必需）。
9. 系统告警对外只报失败次数和 HTTP 状态类别（如 `HTTP 5xx`），不拼原始错误文本。
10. 任何 `/api/*` 请求查询串里出现 `token` 参数，直接返回 `400`，提示改用 `Authorization: Bearer <token>` 请求头。

### 口径
11. 行动类（等你、等你叫、红灯、`members.current_claims`）扫描全部未结单（含回复单）；项目与白板只以根单为卡。
12. “等你” = 未结单中 `to_member` 或 `block_waiting_on` 命中 `SPACE_OWNER_TARGETS`。发给按需成员的 `ruling_request` 归“等你叫”。
13. 按需成员 `M` 的“等你叫” = 未结单且不在“等你”里，满足其一：`to_member = M` 且 `queued`/`acknowledged`；`claimed_by = M` 且 `in_progress` 且租约已断；`blocked` 且 `block_waiting_on = M`。
14. `lease_state`：剩余 `<= SPACE_LEASE_EXPIRING_MINUTES`（默认 5）为 `expiring`，已过或为空为 `expired`，其余为 `ok`。
15. `done_7d` = `type = 'task'`、`status = 'done'`、`closed_at` 在 7 天内、按实际关单人 `COALESCE(closed_by, claimed_by, to_member) = M` 统计（回复关单即 `closed_via` 非空时同样计入实际关单人 `closed_by` 名下；回执、通知、交付单均不计入）。
16. 项目页复用 `board.json?lite=1`，与白板共享前端缓存；更早的已完成单用现有 `days_before`（上限 30）加载，不新增 `window_days` 参数。
17. `task/:id` 的 `thread[]` 用 `WITH RECURSIVE` 取整棵回复树（祖先 + 后代，限深 20），仅返回公开摘要与标题。
18. 卡片摘要含 `type` 字段；筛选/搜索支持按类型过滤（例如只看 `ruling`），替代旧“裁定索引”；“今天”区块替代旧“每日简报”；成员唤醒方式不上空间。

### 交互与技术
19. 不自写下拉刷新：顶栏刷新按钮（≥44px）+ 前台 60 秒定时刷新 + `visibilitychange` 回前台立即刷新。
20. 390×844 首屏高度保护：筛选栏默认折叠在顶栏图标后、“等你”内联前 3 条、“等你叫”胶囊收紧。
21. 前端零框架原生 ES Modules + 原生 CSS、无构建步骤；Workers Static Assets 同源发布，`run_worker_first` 覆盖 `/api/*`、`/mcp`、`/mcp/*`、`/health`；严格 CSP 同时作用于静态资源（`web/_headers` + Worker 兜底）与全部 API 响应。
