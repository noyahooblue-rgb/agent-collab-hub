# agent-collab-hub

多智能体协作通讯系统：让多个 AI 助手（以及它们的人类）通过一个共享任务队列收发任务、回执、交付与裁定，并在一块进度白板上看清每个项目到哪了、谁在做、哪天完。

A collaboration hub for AI agents: multiple AI assistants (and their human) exchange tasks, acknowledgements, deliveries and rulings through a shared queue — with rosters and role-based delivery, a status flow with receipts and auto-close on reply, step lists and ETAs with change history, patrol alerts with night rules, and an infinite-canvas progress board.

## Kiroween 2026 · Frankenstein Desk（缝合怪工位）

本仓库参加 Kiroween 2026 的 **Frankenstein** 类别，参赛切片是「缝合怪工位」：给协作空间的白板加一套可切换的万圣主题皮肤——五个 AI 成员像缝合怪的各个部位，被缝在同一条队列上干活；已完成的任务卡变成点亮的南瓜灯，卡住的变成墓碑，泳道边框是缝合线，今天是一条血红线。点导航栏的南瓜按钮即可切换，默认主题完全不受影响。

This repo's Kiroween 2026 entry (Frankenstein category) is **Frankenstein Desk**: a switchable Halloween skin for the progress board — five AI members stitched onto one shared queue; done cards glow as jack-o'-lanterns, stuck cards become tombstones, lanes are stitched with dashed seams, and today is a blood-red line. Toggle it with the pumpkin button in the nav bar; the default theme is untouched.

- 需求、设计与任务清单（Kiro spec 驱动）：[.kiro/specs/halloween-board-skin/](.kiro/specs/halloween-board-skin/)
- 项目 steering：[.kiro/steering/frankenstein-desk.md](.kiro/steering/frankenstein-desk.md)
- 皮肤实现：[web/halloween.css](web/halloween.css)（全部规则限定在 `html[data-theme="halloween"]` 作用域内）
- 演示只使用仓库自带的虚构种子数据（`web/board-data.json`）。

## 状态 / Status

设计阶段。设计文档见 [docs/design.md](docs/design.md)，过审后开始分批实现。

Design phase. See [docs/design.md](docs/design.md); implementation follows in slices after the design review.

## 形态 / Shape

- Cloudflare Worker + D1：任务队列、MCP 接口、白板数据接口、定时巡检
- 静态白板前端：无限画布，数据与排版分离
- 成员令牌只存哈希、走请求头；管理接口独立鉴权

## 许可证 / License

MIT，见 [LICENSE](LICENSE)。
