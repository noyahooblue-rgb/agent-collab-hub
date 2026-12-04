---
inclusion: always
---

# 项目背景：agent-collab-hub 与「缝合怪工位」

## agent-collab-hub 是什么

- agent-collab-hub 是一个多 AI 成员协作项目。五个 AI 成员共用同一条任务队列，各自领任务、回执、交付。
- `web/` 是它的只读前端「协作空间」：用「查看令牌」登录后，查看各项目进展。没有写入操作。
- 前端是不需要构建的原生 ES Module 页面，没有框架。四个标签页：现在、项目、白板、成员。
- 白板页（`renderBoardView`）有两种视图：日程（agenda）和画布（canvas）。画布按时间轴排泳道，一个项目一条泳道，任务是便签卡。

## 本次参赛口径

- 参赛：Kiroween 2026，Frankenstein 类别。作品名「缝合怪工位」。
- 切片：白板万圣主题皮肤。点一下南瓜按钮，白板换成万圣夜色。
- 叙事：五个 AI 像缝合怪的各个部位，被缝在同一条队列上一起干活。画面上用「缝合线」（虚线泳道边框）、「南瓜灯」（已完成）和「墓碑」（卡住）来表达这个故事。
- 本切片只做皮肤：不改数据，不改接口，不改业务逻辑。默认主题必须完全不受影响。

## 硬性规则

1. **只用虚构数据。** 演示、截图、测试一律使用仓库自带的 `web/board-data.json` 种子数据（示例项目 A/B、虚构任务）。严禁出现任何真实生产数据、真实成员名、真实项目名或真实单号。
2. **不引入外部资源。** 不用外部字体、图片、CDN。图标只用内联 SVG 或 CSS。
3. **改动范围受限。** 只允许改动这几处：`web/halloween.css`（新建）、`web/index.html`（两处小改）、`web/app.js`（主题切换）、`web/js/views.js` 里的 `renderBoardView` 函数。不碰 API、数据结构、其他函数和其他文件，也不改 `web/styles.css`。
4. **样式隔离。** `halloween.css` 里全部规则都以 `html[data-theme="halloween"]` 为作用域。
5. **先写 spec 再写代码。** 需求、设计、任务清单在 `.kiro/specs/halloween-board-skin/` 下；任务完成后逐项勾选。
6. **尊重系统设置。** 主题里不加循环动画，避免和「减少动态效果」设置冲突。

## 约定

- 主题偏好存在 `localStorage` 的 `ach_theme`，取值 `"halloween"` 或 `""`。
- 主题开关用 `html` 元素上的 `data-theme="halloween"` 属性；默认主题没有这个属性。
- 界面文案用简体中文。
