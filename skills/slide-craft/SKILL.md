---
name: slide-craft
description: >-
  Team-owned presentation and PPT design system (v0.2): projection-safe typography and contrast
  floors, editorial pyramid structure, anti-slop slide rules, dual-track PPTX/HTML engineering,
  scene playbooks, and automated slide lint/contrast checks. Use whenever planning, designing,
  building, or reviewing PowerPoint (.pptx), Keynote, Slidev, Marp, or HTML slide decks.
---

# 团队自主演示 / PPT 设计与验收协议（v0.2）

本 Skill 是团队自主设计体系的演示媒介执行入口。跨媒介共享审美基因见 [FOUNDATION.md](../../FOUNDATION.md)，演示端单一事实来源见 [GUIDE.md](../../domains/slides/GUIDE.md)，投屏安全工艺词库见 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)。**严格隔离 Web 交互规则，绝不把网页焦点环、热区、毛玻璃与长文行宽搬进幻灯片。**

---

## 执行流程（4 步闭环）

### 1. 动工前写《演示规格》并定 3 维坐标（10 行内定死）
1. **受众、放映环境与交付形态**：写明 **亮室投影 / 暗室大屏 / 离线阅读稿**，以及 **现场口述版（低密度）vs 离线自读版（结构化）**；锁定输出轨道（**原生可编辑 `.pptx`** 或 **固定 `1920×1080` HTML 演示稿**）。
2. **3 维风格坐标（1–10 分）**：
   - **叙事张力**：`1–3` 冷静证据链 / `4–6` 金字塔结论驱动 / `7–10` 舞台剧透递进
   - **信息密度**：`1–3` 公告牌大留白 / `4–6` 观点+主证据平衡 / `7–10` 离线自读文档页
   - **视觉表现**：`1–3` 极简出版工程风 / `4–6` 模块化框景与真实截帧 / `7–10` 电影感满出血主视觉
3. **颜色角色（5–6 角色，单主题锁定）**：画布 / 表面 / 主次墨色 / 强调色（拆 `--accent` 填充、`--accent-ink` 小字高对比、`--accent-on` 反色字）/ 状态语义色；亮室投影默认浅底深字。
4. **5 档字号 Token（基准 `13.333×7.5 in` / `960×540 pt`）**：`hero` / `title` / `sub` / `body`（现场 `≥ 18 pt`，阅读稿 `≥ 14 pt`）/ `meta`（`11–13 pt`）。
5. **幽灵大纲 + 证据台账**：先列出整套 Action Title，确认只读标题即可串起完整逻辑；凡涉及数字先挂来源，严禁编造。

### 2. 制作期守住 6 条投屏与编辑工程硬底线
1. **16:9 画布与物理安全区**：锁 `13.333×7.5 in`（PptxGenJS 用 `LAYOUT_WIDE`，HTML 锁 `1920×1080` 等比舞台）；左右上边距 `≥ 5%`，核心内容避开底部 `8–10%` 前排遮挡危险带。
2. **投屏抗洗白对比度**：亮室投影文字硬底线 `≥ 5.5:1`（推荐 `≥ 7.0:1`），屏显 `≥ 4.5:1`，图轴/框线 `≥ 3.0:1` 且线宽 `≥ 1.25 pt`；禁用 `backdrop-filter` 毛玻璃、暗底细体（100–300）与靠浅阴影区隔白底白卡。
3. **跨端 CJK 字体纪律**：严禁 `SimSun` 假粗体与可变字体坍塌；`.pptx` 同时声明 `a:latin` 与 `a:ea` 并优先静态 `.ttf`；外发必附原生导出的锁定 `.pdf`。
4. **一页一结论 + 反 AI 味硬禁令**：拒绝要点墙、连续 `≥ 3` 页同版式、标题下彩线、卡片侧边彩条、底部 `KEY/POINT` 总结条、填充卡外再套框、彩色 Emoji 图标、空白“Thank You”尾页（改为核心结论 + 联系方式/讨论问题）。
5. **净墨数据可视化**：原生图表优先，零 3D、去网格与外框、值轴从 `0` 起步、灰底单色高亮核心系列、直接标值取代角落图例；禁贴模糊论文截图。
6. **静态 PDF 完整 + 克制动效**：每页最终静止态须信息完整零遮挡；动效仅限 Morph/Magic Move 或 `≤ 3` 步渐进揭示，HTML 禁 `transition: all`。

### 3. 自动化脚本硬验收（必须实跑，0 失败）
```bash
node "$HOME/.gemini/config/skills/slide-craft/scripts/contrast.mjs" <目标.html或.css> --preset projection
node "$HOME/.gemini/config/skills/slide-craft/scripts/lint-slides.mjs" <目标.pptx|.html|.md> --mode projection
```
*(若为纯屏幕/线上录屏分享，可切 `--preset screen` 与 `--mode screen`；离线阅读稿按需加 `--min-body-pt 14 --max-words 180`。)*

### 4. 双分辨率视觉复查（自动化与视觉报告分开出具）
- **4 列缩略总览图（Contact Sheet）**：仅用于核对全套节奏、重心分布、留白呼吸与版式变化，不拿缩略图盖章零缺陷。
- **全分辨率逐页图（宽 `≥ 1000 px` / `≥ 150 dpi`）**：逐页检查文字溢出、图文重叠、CJK 字形（0 豆腐块 / 0 宋体退化）与安全区；任意 1 页发现缺陷须通查全套；无 LibreOffice 时走浏览器或 PowerPoint/WPS 原生导出 PDF 复检。

---

## 场景路由（每次开工只加载核心 + 最多 1 个匹配场景）
- **答辩 / 技术评审**：加载 [defense-review.md](../../domains/slides/scenes/defense-review.md)
- **汇报 / 商业提案**：加载 [executive-proposal.md](../../domains/slides/scenes/executive-proposal.md)
- **发布会 / 作品展示**：加载 [keynote-showcase.md](../../domains/slides/scenes/keynote-showcase.md)
- **教学 / 技术分享**：加载 [workshop-talk.md](../../domains/slides/scenes/workshop-talk.md)
- **需要精准投屏工艺词与参数**：按需查表 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)
