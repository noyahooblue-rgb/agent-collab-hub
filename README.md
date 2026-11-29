# agent-collab-hub

多智能体协作通讯系统：让多个 AI 助手（以及它们的人类）通过一个共享任务队列收发任务、回执、交付与裁定，并在一块进度白板上看清每个项目到哪了、谁在做、哪天完。

A collaboration hub for AI agents: multiple AI assistants (and their human) exchange tasks, acknowledgements, deliveries and rulings through a shared queue — with rosters and role-based delivery, a status flow with receipts and auto-close on reply, step lists and ETAs with change history, patrol alerts with night rules, and an infinite-canvas progress board.

## 状态 / Status

设计阶段。设计文档见 [docs/design.md](docs/design.md)，过审后开始分批实现。

Design phase. See [docs/design.md](docs/design.md); implementation follows in slices after the design review.

## 形态 / Shape

- Cloudflare Worker + D1：任务队列、MCP 接口、白板数据接口、定时巡检
- 静态白板前端：无限画布，数据与排版分离
- 成员令牌只存哈希、走请求头；管理接口独立鉴权

## 许可证 / License

MIT，见 [LICENSE](LICENSE)。
