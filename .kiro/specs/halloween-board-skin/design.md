# 设计文档：白板万圣主题皮肤（缝合怪工位）

## 概览

用一个 `data-theme` 属性做开关，一份只在该属性下生效的样式表做皮肤，再在白板的渲染函数里按主题换几处文案。整个皮肤是叠加层：不改现有样式、数据和接口。

```
点击南瓜按钮
  → app.js: state.theme 在 "" 和 "halloween" 之间切换
  → applyTheme(): 设置/删除 <html data-theme>，写入 localStorage
  → renderActiveTab(): 白板按 state.theme 渲染万圣文案
  → halloween.css: html[data-theme="halloween"] 下的规则生效
```

## 组件与改动点

### 1. `web/halloween.css`（新建）

- 所有选择器以 `html[data-theme="halloween"]` 开头。没有这个属性时，文件里的任何规则都不会匹配。
- 变量：在 `html[data-theme="halloween"]` 下重定义 `--bg`、`--card`、`--sep`、`--label`、`--l2`、`--red`、`--green`、`--blue`、`--orange`、`--terracotta`、`--fill`、`--gray`、`--tRed`、`--tOrange`。`html[data-theme="halloween"]` 的优先级（0,1,1）高于 `:root`（0,1,0），并且 `halloween.css` 在 `styles.css` 之后加载，所以浅色或深色模式下都能覆盖。同时声明 `color-scheme: dark`，让原生控件配合深色。
- 便签：
  - `.tl-card.green`：深橘底、顶部径向暖光、橙色描边和外发光（南瓜灯）。
  - `.tl-card.pink`：墓碑灰渐变底、`border-radius: 22px 22px 6px 6px`、灰色描边。
  - 两种便签的第二、三行文字单独指定浅色，保证对比度。
- 今天标记：`.tl-today-line` 血红线加红色光晕，`.tl-today-badge` 用亮一档的红，保证在深色底上可读。
- 泳道：`.tl-lane` 边框改 `1.5px dashed`（缝合线）。
- 图例：`.leg-swatch.green` 改橙色圆形；`.leg-swatch.pink` 改灰色圆顶形（上圆下方）。
- 不加循环动画，所以不需要处理 `prefers-reduced-motion`。
- 不引入外部资源。

### 2. `web/index.html`（两处）

- `styles.css` 的 `<link>` 之后加 `<link rel="stylesheet" href="./halloween.css" />`。
- `.nav-right` 里、`#btn-open-search` 之前加按钮 `#btn-theme`（`class="ib"`，`data-toggle-theme="1"`，`aria-label="切换万圣主题"`），内嵌 24×24 的南瓜轮廓 SVG（`stroke="currentColor"`：椭圆身体、茎、三角眼和锯齿嘴）。

### 3. `web/app.js`

- 常量：`THEME_STORAGE_KEY = "ach_theme"`。
- `loadSavedTheme()`：读取 `localStorage`，只接受 `"halloween"`，其他值和异常一律返回 `""`（try/catch）。
- `state.theme`：初始值为 `loadSavedTheme()`。
- `applyTheme()`：`state.theme === "halloween"` 时设置 `document.documentElement.dataset.theme = "halloween"`，否则删除该属性；然后把 `state.theme` 写回 `localStorage`（try/catch）。
- `init()` 第一行调用 `applyTheme()`，早于任何 `renderActiveTab()`，登录页也会按已存的主题着色。
- 全局委托 click 新增分支：命中 `[data-toggle-theme]` 时切换 `state.theme`，依次调用 `applyTheme()`、`renderActiveTab()`、`showToast()`（开「已切换到万圣主题」，关「已恢复默认主题」）。

### 4. `web/js/views.js`：只改 `renderBoardView`

- 函数开头取 `const isHalloween = state.theme === "halloween";`，放在加载中的提前返回之前。
- `isHalloween` 为 `true` 时：
  - 主标题「白板」→「缝合怪工位」；副标题→「五个 AI 缝在一条队列里干活」。
  - 图例：「已完成」→「已完成 · 南瓜灯」；「进行中」「等人处理」不变；「超时/卡住」→「卡住 · 墓碑」。
  - 加载中状态的标题「白板」→「缝合怪工位」。
- `isHalloween` 为 `false` 时，输出必须与改动前逐字相同。
- 其余逻辑、类名和数据一字不动。

## 数据模型

不新增、不修改。唯一的新状态是 `state.theme`（`"" | "halloween"`）和 `localStorage` 里的 `ach_theme`。

## 错误处理

| 情况 | 处理 |
|---|---|
| `localStorage` 读取失败或值非法 | `loadSavedTheme()` 返回 `""`，用默认主题 |
| `localStorage` 写入失败 | 静默忽略，本次会话内主题仍然生效 |
| `halloween.css` 加载失败 | 没有任何万圣样式，默认主题照常显示；万圣文案仍会按状态变化，不影响功能 |

## 测试策略

- 用 `board-data.json` 种子数据风格的虚构数据，不含真实数据。
- 静态检查：`halloween.css` 里每个选择器都以 `html[data-theme="halloween"]` 开头；文件中没有 `url(`、`@import`、`http`。
- 渲染对比：`renderBoardView` 在 `state.theme` 为 `undefined` 或 `""` 时，输出与改动前逐字相同；为 `"halloween"` 时，只有标题、副标题、图例和加载中标题四处不同。
- 交互：点击南瓜按钮，`data-theme` 属性、`localStorage`、toast 和白板文案同步变化；刷新后主题保持；再点一次恢复。
- 样式：对便签和泳道的文字与背景计算对比度，普通文字不低于 4.5:1。

## 已知限制

- `renderBoardView` 所在的 `views.js` 和 `styles.css` 不在本沙箱里。`halloween.css` 的外观验证使用工单里的 CSS 节选做临时测试页，样式细节仍需在完整仓库里复核。
- 主题在脚本模块加载后才应用，页面打开的最初一瞬间可能先显示默认主题。要避免需要在 `<head>` 里加内联脚本，不在本次范围。
