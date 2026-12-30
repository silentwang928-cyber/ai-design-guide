---
name: slide-craft
description: >-
  Team-owned presentation and PPT design system (v0.3): native editable .pptx engineering,
  projection-safe typography and contrast floors, cardless-first editorial layouts, CAD/chart asset
  hygiene, scene playbooks, and automated OOXML lint/contrast checks. Use whenever planning,
  designing, building, or reviewing PowerPoint (.pptx) or Keynote slide decks.
---

# 团队自主演示 / PPT 设计与验收协议（v0.3 · 原生 `.pptx` 单轨版）

本 Skill 是团队自主设计体系的演示媒介执行入口。跨媒介共享审美基因见 [FOUNDATION.md](../../FOUNDATION.md)，演示端单一事实来源见 [GUIDE.md](../../domains/slides/GUIDE.md)，去卡片化版式与投屏工艺词库见 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)。**严格隔离 Web 交互规则，统一以原生可编辑 `.pptx`（+ 原生导出锁定 `.pdf`）为唯一主交付轨道。**

---

## 执行流程（4 步闭环）

### 1. 动工前写《演示规格》并定 3 维坐标（10 行内定死）
1. **受众、放映环境与交付物**：写明 **亮室投影 / 暗室大屏**，以及 **现场口述版（低密度）vs 离线自读版（结构化）**；主交付锁定 **原生可编辑 `.pptx`（16:9 `13.333×7.5 in`）+ 原生导出锁定 `.pdf`**。
2. **3 维风格坐标（1–10 分）**：
   - **叙事张力**：`1–3` 冷静证据链 / `4–6` 金字塔结论驱动 / `7–10` 舞台剧透递进
   - **信息密度**：`1–3` 公告牌大留白 / `4–6` 观点+主证据平衡 / `7–10` 离线自读文档页
   - **视觉表现**：`1–3` 极简出版工程风 / `4–6` 去卡片编辑部风与去背实景 / `7–10` 电影感满出血主视觉
3. **颜色角色（5–6 角色，单主题锁定）**：画布 / 表面 / 主次墨色 / 强调色（拆 `--accent` 填充、`--accent-ink` 小字高对比、`--accent-on` 反色字）/ 状态语义色；亮室投影默认浅底深字。
4. **5 档字号 Token（基准 `13.333×7.5 in` / `960×540 pt`）**：`hero` / `title` / `sub` / `body`（现场 `≥ 18 pt`，阅读稿/紧凑表 `≥ 14 pt`）/ `meta`（`11–13 pt`）。
5. **幽灵大纲 + 证据台账**：先列出整套 Action Title，确认只读标题即可串起完整逻辑；凡涉及数字先挂来源，严禁编造。

### 2. 制作期守住 6 条原生 `.pptx` 投屏与视觉硬底线
1. **16:9 画布、安全区与防爆框冗余**：锁 `13.333×7.5 in`（PptxGenJS 用 `LAYOUT_WIDE`）；外缘 `≥ 5%`，核心内容避开底部 `10%` 遮挡危险带；固定高度文本容器必须多留 **`≥ 20–25%` 垂直余量与 `≥ 12%` 水平余量**，或优先开放无框排版防爆字。
2. **投屏抗洗白对比度 + 零装饰投影**：亮室文字硬底线 `≥ 5.5:1`（推荐 `≥ 7.0:1`），图轴/框线 `≥ 3.0:1` 且线宽 `≥ 1.25 pt`；**严禁给分隔线、扁平卡片、图表框、截图框加默认投影**；色块与边框二选一，禁三件套叠套。
3. **跨端 CJK 字体与真实符号纪律**：严禁 `SimSun` 假粗体与可变字体坍塌；`.pptx` 同时声明 `a:latin` 与 `a:ea` 并优先静态 `.ttf` 或系统无衬线；上下标用真实 OOXML `baseline`（禁 `σ_F`/`F_t`），禁漏 `____`/`__X__`/`00_` 前缀，禁劈断负号小数；复杂原理图用 `≥ 300 DPI` 透明底 PNG 无框嵌入。
4. **去卡片化（Cardless-First）+ 反电报体 + 反 AI 味**：全套 `≥ 6` 页时，**至少 50% 正文页禁止使用填充卡片**（改用细线目录轨、非对称留白、大数字锚点、无外框表与无框脊线流程）；压字数靠删次要点或拆页，禁砍成晦涩电报缩写；禁连续 `≥ 3` 页同版式、空心巨卡、标题下彩线、侧边彩条、彩色 Emoji 与空白“Thank You”尾页。
5. **净墨图表与 CAD/图纸预处理**：原生图表去网格/去外框/去阴影、零 3D、值轴从 `0` 起、有上限必在坐标系内画虚线阈值线、单比值勿用空洞双柱；CAD/3D 必须纯白融底或透明去背（禁默认灰渐变套娃框）；大图纸/A2 必做高清局部放大（禁缩成糊图）。
6. **静态 PDF 完整 + 克制动效**：每页最终静止态零遮挡；动效仅限 Morph 或 `≤ 3` 步渐进揭示。

### 3. 自动化脚本硬验收（必须实跑，0 `[FAIL]`）
```bash
# 1. 制作前校验语义调色盘对比度
node "$HOME/.gemini/config/skills/slide-craft/scripts/contrast.mjs" --preset projection --fg "#1F242D" --bg "#FAF9F5"

# 2. 成品原生 .pptx 全量工程体检（含爆框估算、表格、阴影/卡片占比、占位符与对比度）
node "$HOME/.gemini/config/skills/slide-craft/scripts/lint-slides.mjs" <目标.pptx> --mode projection
```
*(纯屏显/线上录屏切 `--preset screen` 与 `--mode screen`；离线阅读稿按需加 `--min-body-pt 14 --max-words 180`。)*

### 4. 原生导图与双分辨率视觉终检（7 项必杀清单）
- **优先原生渲染**：用本机 **PowerPoint / WPS 原生导出 `.pdf`** 并转 `≥ 150 dpi`（宽 `≥ 1000 px`）逐页 PNG + 4 列 Contact Sheet（仅无桌面 Office 时降级 LibreOffice 且禁中西文手打空格）。
- **4 列 Contact Sheet**：审全套节奏起伏、无框页占比与留白重心（不拿缩略图盖章零瑕疵）。
- **全幅逐页图过 7 项必杀清单**（任 1 页命中任 1 项即打回通查）：① 零爆框压边 ② 零孤字与劈断负号 ③ 零 `____`/`__X__`/`00_`/`σ_F` 泄露 ④ 零灰底裸截套娃框 ⑤ 零不可读微缩图纸 ⑥ 零分隔线/扁平卡投影且无框页 `≥ 50%` ⑦ 零字距空洞与字体坍塌。

---

## 场景路由（每次开工只加载核心 + 最多 1 个匹配场景）
- **答辩 / 技术评审**：加载 [defense-review.md](../../domains/slides/scenes/defense-review.md)
- **汇报 / 商业提案**：加载 [executive-proposal.md](../../domains/slides/scenes/executive-proposal.md)
- **发布会 / 作品展示**：加载 [keynote-showcase.md](../../domains/slides/scenes/keynote-showcase.md)
- **教学 / 技术分享**：加载 [workshop-talk.md](../../domains/slides/scenes/workshop-talk.md)
- **去卡片版式原语与精准投屏工艺词**：按需查表 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)
