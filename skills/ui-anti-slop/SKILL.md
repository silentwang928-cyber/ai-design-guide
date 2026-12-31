---
name: ui-anti-slop
description: >-
  Team-owned UI/UX design system (v0.5): domain-differentiated 4 archetypes with 5 non-overlapping
  fingerprints, 6 mood-mapped 3-color palettes, gallery de-admin layout, Linear/Geist/Rams craft
  (Anti Card-Soup, hairline borders, 400/500/600 weight discipline, quantitative-only SVG),
  runtime JS & duplicate-ID safety, craft vocabulary, scene playbooks, and automated contrast/lint
  checks. Use whenever designing, building, or reviewing any web, desktop, or mobile interface.
---

# 团队自主 UI / UX 设计与验收协议（v0.5 · 执行入口）

> **单一事实来源（SSOT）**：跨媒介基因见 [FOUNDATION.md](../../FOUNDATION.md)，全部 Web UI 工程与审美细则唯一定义于 [GUIDE.md](../../domains/ui/GUIDE.md)，材质与动效 CSS 词典见 [craft-vocabulary.md](../../domains/ui/craft-vocabulary.md)。本入口只管流程与路由，**不复述细则**。

---

## 4 步执行闭环

### 1. 动码前 10 行《设计规格》（先定题材基因再写代码）
1. **题材情绪 → 审美原型（4 选 1，5 指纹互不重叠，见 `GUIDE.md` 一）**：先判产品面向谁与核心情绪，再选定 **A. Linear 暗色一体**（多条目左栏，`6–8px`） / **B. 精密仪器/暗房台**（中央舞台+顶底控制台，`2–4px`） / **C. 先锋画廊/策展出版**（极简顶栏+非对称大图版，`0–4px`） / **D. 温润阅读/生活治愈**（单栏居中舞台，`12–16px`）；严禁跨题材复读“暖米白 + 砖红 + 250px 左栏”。
2. **题材三色盘与字号 Token**：从 `GUIDE.md` 6 组题材三色盘择一（主底 + 主墨 + 单主强调色，守 90/10）+ 5–6 档 `--fs-*` Token（三档字重 `400/500/600`）。
3. **视觉锚点与唯一动效主角**：确定 1 处真实定量 `1px` SVG 或拟真终端锚点（禁四方框简笔画流程图）及每屏唯一动效主角。
4. **增量精修防重写**：改既有页面时仅动指定模块，严禁擅自重写原有配色、文案或正常交互。

### 2. 编码期 6 条底线索引（细则以 `GUIDE.md` 二 为准）
1. **对比度、发丝线与题材极性**：文字 `≥ 4.5:1`（暗色亮状态块禁配白字），交互边界 `≥ 3:1`；结构分隔与未选中标签只用 `--border`；按原型默认极性起步（同时支持一键切主题与跟系统），单一 `html[data-theme="dark"]` 源且暗色阶梯单调递增。
2. **字号、三档字重与光学字距**：全走 `--fs-*`（禁半像素；正文/按钮/输入/代码 `≥ 12–14px`）；`400/500/600` 禁滥用 `700`；大字负字距、数字 `tabular-nums`、禁 `SimSun` 假粗体。
3. **去卡片化、贴纸预算与弹层分级**：面不嵌套（主角放大、三格节奏 `8/16/24px`）；单行贴纸预算 `≤ 1`；Liquid Glass 仅限导航/小浮层；弹层按打断分级（`Tooltip/Toast+撤销/Alert/PopConfirm/Modal/Drawer`），弹窗按钮直写动作结果；单色矢量图标零 Emoji。
4. **零报错、ID 唯一、零位移与原地更新**：内联 JS 零语法错与未声明变量；严禁静态重复 `id` 及用 `innerHTML`/`cloneNode` 复制含 `id` 容器到移动抽屉；手机断点禁误藏纯图标 `<svg>` 且热区覆盖 `range/number`；高频带 `transition` 控件就地改 class/属性；`input` 禁 `Math.max` 覆写且判空防 `0`；宽 SVG 按实际渲染宽保等效字号 `≥ 9.5px`。
5. **物理连续与零拖影**：高频控制台 Tab 切页禁整块面板 `translateY`；单层顺序交接；高频 `< 260ms` 瞬达；禁 `transition: all`。
6. **真实定量优先**：零虚构数据，内联 SVG 只画真实定量数据图形。

### 3. 自动化双脚本硬验收（必须实跑，0 `[失败]`）
```bash
node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/contrast.mjs" <目标.html或.css>
# 严格校验静息 --border-control >= 3.0:1 时追加 --strict-borders
node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/lint-ui.mjs" <目标.html或.css>
```
*(定向豁免注解速查见 `GUIDE.md` 四。)*

### 4. 真浏览器多尺度复查（可运行界面必做）
实测桌面（`1440×900`）+ 移动（`390×844`）+ 明暗双模式：确认 0 控制台报错、0 横向溢出、1/4 缩略重心均衡、以及正反向切换与快速连按无拖影/无内联样式残留。

---

## 场景路由（每次只加载 `FOUNDATION + GUIDE + 最多 1 个匹配场景`）
- **效率工具 / 后台 / 仪表盘**：[scenes/dashboard-tool.md](../../domains/ui/scenes/dashboard-tool.md)
- **知识阅读 / 笔记 / 备考工作台**：[scenes/reading-workbench.md](../../domains/ui/scenes/reading-workbench.md)
- **产品官网 / 作品集 / 叙事展示页**：[scenes/marketing-showcase.md](../../domains/ui/scenes/marketing-showcase.md)
- **AI Agent / 对话式工作台**：[scenes/agent-chat.md](../../domains/ui/scenes/agent-chat.md)
- **材质与动效工程词典（按需查表）**：[craft-vocabulary.md](../../domains/ui/craft-vocabulary.md)
- **外部按需辅助**：Apple 生态参考 `apple-design`；现代 Web 原生 API 同步触发 `modern-web-guidance`。
