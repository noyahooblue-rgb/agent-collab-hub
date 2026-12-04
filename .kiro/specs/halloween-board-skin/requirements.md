# 需求文档：白板万圣主题皮肤（缝合怪工位）

## 简介

给 agent-collab-hub 的只读前端「协作空间」加一个可开关的万圣主题皮肤，作品名「缝合怪工位」，参加 Kiroween 2026 Frankenstein 类别。皮肤只改变白板的外观和少量文案，不改变数据、接口和业务逻辑。默认主题保持原样。

## 范围

- 在范围内：新建 `web/halloween.css`；`web/index.html` 两处小改；`web/app.js` 的主题状态与切换；`web/js/views.js` 中 `renderBoardView` 一个函数的文案。
- 不在范围内：API、数据结构、`renderBoardView` 以外的函数、`web/styles.css`、其他文件。

## 需求

### 需求 1：主题开关

**用户故事：** 作为查看者，我想点一下按钮就切换万圣主题，这样我可以按喜好选择外观。

#### 验收标准

1. WHEN 页面进入登录后的主界面 THEN 顶部导航右侧 SHALL 在搜索按钮之前显示一个南瓜图标按钮（`#btn-theme`），无障碍名称为「切换万圣主题」。
2. WHEN 用户点击南瓜按钮且当前为默认主题 THEN 系统 SHALL 在 `<html>` 上设置 `data-theme="halloween"`，重新渲染当前页签，并提示「已切换到万圣主题」。
3. WHEN 用户点击南瓜按钮且当前为万圣主题 THEN 系统 SHALL 移除 `<html>` 上的 `data-theme` 属性，重新渲染当前页签，并提示「已恢复默认主题」。
4. WHEN 用户刷新或重新打开页面 THEN 系统 SHALL 恢复上次选择的主题。
5. IF 读取或写入 `localStorage` 失败 THEN 系统 SHALL 退回默认主题，且不抛出错误、不影响页面其他功能。

### 需求 2：万圣配色与组件造型

**用户故事：** 作为查看者，我想在万圣主题下看到有故事感的白板，这样我一眼就能认出各种状态。

#### 验收标准

1. WHEN 主题为万圣 THEN 调色变量 `--bg`、`--card`、`--sep`、`--label`、`--l2`、`--red`、`--green`、`--blue`、`--orange`、`--terracotta`、`--fill`、`--gray`、`--tRed`、`--tOrange` SHALL 被重定义为深紫黑夜色系。
2. WHEN 主题为万圣 THEN 绿色便签（已完成）SHALL 显示南瓜橙底色和光晕，像点亮的南瓜灯。
3. WHEN 主题为万圣 THEN 粉色便签（超时或卡住）SHALL 显示墓碑灰底色，上边圆角大、下边圆角小。
4. WHEN 主题为万圣 THEN 今天红线（`.tl-today-line`）和今天标记（`.tl-today-badge`）SHALL 使用血红色。
5. WHEN 主题为万圣 THEN 泳道（`.tl-lane`）边框 SHALL 为虚线，像缝合线。
6. WHEN 主题为万圣 THEN 图例中「已完成」色块 SHALL 为橙色圆形，「超时/卡住」色块 SHALL 为灰色圆顶形。
7. WHEN 主题为万圣 THEN 便签和泳道上的文字与其背景 SHALL 达到 WCAG AA 对比度（普通文字不低于 4.5:1）。

### 需求 3：万圣文案

**用户故事：** 作为查看者，我想让白板的标题和图例也带上主题的故事，这样整体更完整。

#### 验收标准

1. WHEN 主题为万圣 THEN 白板主标题 SHALL 为「缝合怪工位」，副标题 SHALL 为「五个 AI 缝在一条队列里干活」。
2. WHEN 主题为万圣 THEN 图例文案 SHALL 为：「已完成 · 南瓜灯」「进行中」「等人处理」「卡住 · 墓碑」。
3. WHEN 主题为万圣且白板数据尚在加载 THEN 加载中状态的标题 SHALL 为「缝合怪工位」。
4. WHEN 主题为默认 THEN 白板的全部文案和 HTML 输出 SHALL 与改动前逐字一致。

### 需求 4：默认主题不受影响

**用户故事：** 作为不想要万圣主题的查看者，我希望默认外观完全不变。

#### 验收标准

1. WHEN `<html>` 上没有 `data-theme="halloween"` THEN `halloween.css` 里的任何规则 SHALL 不生效。
2. WHEN 主题为默认 THEN `styles.css` 的所有规则、变量和渲染结果 SHALL 保持不变。
3. IF `halloween.css` 加载失败 THEN 默认主题 SHALL 不受影响，页面其他功能 SHALL 照常工作。

### 需求 5：约束

1. 演示和截图 SHALL 只使用虚构种子数据 `web/board-data.json`，不出现任何真实生产数据。
2. 系统 SHALL NOT 引入外部字体、图片或 CDN；图标只用内联 SVG 或 CSS。
3. 系统 SHALL NOT 修改 API、数据结构、`renderBoardView` 以外的函数，以及 `styles.css`。
4. 主题 SHALL NOT 添加循环动画。
