# 任务清单：白板万圣主题皮肤（缝合怪工位）

- [x] 1. 写 steering 与 spec
  - [x] 1.1 `.kiro/steering/frankenstein-desk.md`（项目背景、参赛口径、只用虚构数据）
  - [x] 1.2 `requirements.md`、`design.md`、`tasks.md`

- [x] 2. 新建 `web/halloween.css`（需求 2、4、5）
  - [x] 2.1 在 `html[data-theme="halloween"]` 下重定义 14 个调色变量，并声明 `color-scheme: dark`
  - [x] 2.2 `.tl-card.green`：南瓜橙底色 + 光晕
  - [x] 2.3 `.tl-card.pink`：墓碑灰底色 + 上大下小圆角
  - [x] 2.4 `.tl-today-line`、`.tl-today-badge` 改血红
  - [x] 2.5 `.tl-lane` 边框改虚线
  - [x] 2.6 `.leg-swatch.green` 橙色圆形、`.leg-swatch.pink` 灰色圆顶形
  - [x] 2.7 检查：所有选择器带作用域，无外部资源，文字对比度达标

- [x] 3. 改 `web/index.html`（需求 1）
  - [x] 3.1 `styles.css` 之后加 `halloween.css` 的 link
  - [x] 3.2 `.nav-right` 里、搜索按钮之前加 `#btn-theme` 南瓜按钮（内联 SVG）

- [x] 4. 改 `web/app.js`（需求 1）
  - [x] 4.1 `THEME_STORAGE_KEY`、`loadSavedTheme()`、`state.theme`
  - [x] 4.2 `applyTheme()`，并在 `init()` 最开头调用
  - [x] 4.3 全局委托 click 增加 `[data-toggle-theme]` 分支（切换、应用、重渲染、toast）

- [x] 5. 改 `web/js/views.js` 的 `renderBoardView`（需求 3）
  - [x] 5.1 加 `isHalloween`，换主标题、副标题、四项图例和加载中标题（已在函数副本上完成并验证，改动见 diff）
  - [x] 5.2 默认主题输出与改动前逐字一致（已在函数副本上验证）
  - [x] 5.3 应用到真实 `views.js` 文件：已由 Atlas 在真仓库拼接，git diff 与函数改动逐处一致（2026-12-04 验收）

- [x] 6. 验证
  - [x] 6.1 静态检查：语法、作用域、无外部资源
  - [x] 6.2 渲染对比：默认主题输出不变，万圣主题只变四处文案
  - [x] 6.3 交互：切换、持久化、toast、再次切换恢复
  - [x] 6.4 回传完成清单（路径 + 说明 + sha256）
