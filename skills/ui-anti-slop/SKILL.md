---
name: ui-anti-slop
description: >-
  Team-owned UI/UX design system (v0.2): verifiable engineering floors, anti-cheap creative
  principles, craft vocabulary, scene playbooks, and automated contrast/lint checks. Use whenever
  designing, building, or reviewing any web, desktop, or mobile interface so outputs have original
  visual identity, balanced spatial composition, solid accessibility, and smooth interactions.
---

# 团队自主 UI / UX 设计与验收协议（v0.2 开发版）

本 Skill 是团队自主设计体系的 **Web / 客户端 UI 执行入口**；跨媒介共享视觉底座见 [FOUNDATION.md](../../FOUNDATION.md)，UI 域核心规范与工程底线见 [GUIDE.md](../../domains/ui/GUIDE.md)（单一事实来源），中英文材质与动效工程词库见 [craft-vocabulary.md](../../domains/ui/craft-vocabulary.md)。外部参考（Apple HIG 等）仅作素材，**本协议以团队自主标准为准**。

---

## 执行流程（4 步闭环）

### 1. 动码前写《设计规格》并定 3 维坐标（10 行内定死）
1. **核心任务与产品气质**：一句话说清页面解决什么问题，定出贴合内容的材质与氛围（不套默认 ERP 灰蓝皮）。
2. **3 维风格坐标（1–10 分）**：
   - **布局变化度**：`1–3` 稳重对称 / `4–6` 分栏工作台 / `7–10` 杂志非对称
   - **动效强度**：`1–3` 极简即时 / `4–6` 流畅物理缓冲 / `7–10` 叙事级视差与卷帘
   - **视觉密度**：`1–3` 画廊大留白 / `4–6` 平衡阅读 / `7–10` 高密度驾驶舱
3. **颜色角色（5–6 角色，明暗成对）**：画布 / 表面 / 墨色 / 强调色 / 状态语义色（允许 `soft`/`ink`/`border` 变体），**全站组件一律走变量，禁止弹窗/卡片写死白底**。
4. **字号 Token（5–6 档）**：定义 `--fs-xs` ~ `--fs-xl/2xl`，后续样式只用变量，**禁止散装裸像素与半像素**。
5. **每屏唯一动效主角 + 画面构图**：明确视觉锚点与 1 处核心动效；大屏下通过氛围材质、层次景深或轻可视化微件撑起画面，**不留大片死白荒地，也不靠强塞文字凑满**。
6. **增量精修防重写纪律**：优化既有界面时，仅按要求调整对齐、间距、圆角或指定局部模块，严禁擅自重写原有配色、文案或既有正常交互。

### 2. 编码期守住 6 条工程硬底线（客观可验收，不锁死创意）
1. **双层对比度 + 分级边框 + 暗色分层防穿帮**：明暗文字 **≥ 4.5:1**，输入框/焦点/指示器硬达 **≥ 3:1**，成群标签/预设格静息用 `--border` 降噪；暗色用 `html[data-theme="dark"]` 单一事实源并保持「凹槽底 < 静息态 ≤ 悬停态 < 激活态」单调递增，严禁硬编码白/黑底或将 `*-ink` 误作背景。
2. **字号与字体纪律**：统一走字号 Token；桌面正文 ≥ 13px、移动 ≥ 15px；数字/表格开启 `tabular-nums`；中文加粗标题禁 Windows `SimSun` 假粗体，`STZhongsong` 仅可置于真实多字重衬线体之后兜底。
3. **组件与语义清晰**：单区仅 1 个实心主按钮（开关/切换激活态不抢主按钮）；同语义用同一组件；分段控件不混放“模式”与“视图”；单套矢量图标（禁 Emoji 当 UI 图标）。
4. **无障碍、交互零位移与受控输入闭环**：热区移动 ≥ 44px / 桌面 ≥ 28px（小控件外包 `<label>`）；`:focus-visible`、`tablist` 方向键与 `[aria-current="true"]` 样式完整；小屏顶栏保留主品牌标题，行内代码禁滥用 `white-space: nowrap`，宽幅含字 SVG 窄屏等效字号 ≥ 10px；**主内容上方严禁插拔文档流警示横幅**（改用常驻固定高度状态槽或悬浮层），**交互式表格须声明 `table-layout: fixed` + 徽章 `min-width`**，动态输出/终端区锁 `min-height`；**数字输入框严禁在 `input` 事件中用 `Math.max` 覆写自身 `value`**（仅 `change`/`blur` 校正）；派生状态、策略条件与实时沙箱保持闭环（禁无状态“执行模拟”冗余按钮）。
5. **物理连续、单主角与零拖影**：高频工具台/控制台 Tab 切页**严禁对整块主面板使用 `translateY`**（仅纯 `opacity` 或即时切换，纵向入场仅限单篇精读）；容器高度/内容变化做平滑可打断缓冲；**严禁双层透明文字叠压拖影**；高频连按自动瞬达；**每屏最多 1 个动效主角**；严禁 `transition: all`。
6. **反廉价，不反表现力**：杜绝无源霓虹、旋转流光边框、虚构数据、废话文案与“企业蓝 + 密集表格 + 超长单列表单”CRUD 骨架；无图表控制台须配领域视觉锚点（SVG 拓扑流向图、配额水位微条或拟真 HTTP/CLI 响应终端），用有物理/语义来源的光感、叠层景深、微纹理与克制可视化提升质感。

### 3. 自动化脚本硬验收（必须实跑，0 失败）
执行本 Skill 同目录下的 [scripts/contrast.mjs](../../scripts/contrast.mjs) 与 [scripts/lint-ui.mjs](../../scripts/lint-ui.mjs)（Windows PowerShell / macOS / Linux 通用 `$HOME` 写法，避免裸 `~/` 在 PowerShell 中不展开）：

```bash
node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/contrast.mjs" <目标.html或.css>
# 如需将静息 --border-control 也按 >= 3.0:1 硬拦截，追加 --strict-borders
node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/lint-ui.mjs" <目标.html或.css>
```

### 4. 真浏览器多尺度复查（可运行界面必做）
- **多视口与 1/4 缩略重心检查**：实测大屏（`1440×900` 或 `1280×860`）+ 窄屏（`390×844`）+ 明暗双模式；退远一眼看整页重心与外围氛围，确认无“窄卡孤岛死白”、无横向溢出、0 控制台报错。
- **动态过程检查**：测试过渡中段与正反向切换、快速连按打断，确认无拖影、无内联样式残留。

---

## 场景路由（每次开工只加载底座 + 核心 + 最多 1 个匹配场景）
- **知识阅读 / 笔记 / 备考工作台**：加载 [scenes/reading-workbench.md](../../domains/ui/scenes/reading-workbench.md)
- **产品官网 / 作品集 / 叙事展示页**：加载 [scenes/marketing-showcase.md](../../domains/ui/scenes/marketing-showcase.md)
- **效率工具 / 后台 / 仪表盘**：加载 [scenes/dashboard-tool.md](../../domains/ui/scenes/dashboard-tool.md)
- **AI Agent / 对话式工作台**：加载 [scenes/agent-chat.md](../../domains/ui/scenes/agent-chat.md)
- **需要精准材质/动效实现词**：按需查表 [craft-vocabulary.md](../../domains/ui/craft-vocabulary.md)
- **外部辅助（本仓库外可选外部 Skill，非本仓库内置文件）**：Apple 原生/消费参考 `apple-design`；现代 Web 原生 API 参考 `modern-web-guidance`。
