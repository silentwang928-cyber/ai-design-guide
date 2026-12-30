---
name: slide-craft
description: >-
  Team-owned presentation and PPT design system (v0.4): native editable .pptx engineering,
  projection-safe typography and contrast floors, cardless-first editorial layouts, native OMML
  math & template protocols, CAD/chart hygiene, scene playbooks, and 11-check OOXML repair lint.
  Use whenever planning, designing, building, editing, or reviewing PowerPoint (.pptx) or Keynote decks.
---

# 团队自主演示 / PPT 设计与验收协议（v0.4 · 原生 `.pptx` 单轨版）

本 Skill 是团队自主设计体系的演示媒介执行入口。跨媒介共享审美基因见 [FOUNDATION.md](../../FOUNDATION.md)，演示端单一事实来源见 [GUIDE.md](../../domains/slides/GUIDE.md)，去卡片化与工程工艺词库见 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)。**严格隔离 Web 交互规则，统一以原生可编辑 `.pptx`（+ 原生导出锁定 `.pdf`）为唯一主交付轨道。**

---

## 执行流程（4 步闭环）

### 1. 动工前定规格、勘素材并设 P05 早期门禁（10 行内定死）
1. **环境、模式与交付**：锁定 **亮室投影 / 暗室大屏** 与 **现场口述版 / 离线自读版**；主交付 **原生 `.pptx`（16:9 `13.333×7.5 in`）+ 原生导出锁定 `.pdf`**。
2. **3 维风格坐标（1–10）**：叙事张力（证据链 / 结论驱动 / 舞台递进）· 信息密度（公告牌 / 平衡 / 自读）· 视觉表现（出版工程 / 去卡片编辑部 / 电影满出血）。
3. **5–6 语义色角色 + 5 档字号 Token**：亮室浅底深字，强调色拆填充/小字加深/大标/反色；`960×540 pt` 基准正文现场 **`≥ 18 pt`**（阅读稿/表 `≥ 14 pt`），元标注 `11–13 pt`（严禁 `< 10 pt`）。
4. **素材优先 + 幽灵大纲 + P05 早期门禁**：有图片/CAD 目录先验素材再定纲；先过全套 Action Title 幽灵大纲与证据台账；风格封面预览严守真实性（禁 `"Option A"`/`"preview"` 泄露）；总页数 **`≥ 7` 页时做到 P05 即停下首检校准方法**。

### 2. 制作期守住 6 条硬底线与原生 `.pptx` / 模板工程协议
1. **16:9 安全区与防爆框**：`LAYOUT_WIDE`（`13.333×7.5 in`），左右外缘 **`≥ 0.60 in (4.5% W)`**、上缘 `≥ 4.5% H`、避开底部 `10% H` 危险带；定高容器留 **`≥ 20–25%` 垂直余量**（优先无框排版）。
2. **投屏对比度与零装饰阴影**：亮室文字 `≥ 5.5:1`（推荐 `≥ 7.0:1`），框线/连接线 `≥ 3.0:1`；严禁分隔线、扁平卡与普通截图框加 `<a:outerShdw>` 投影；色块与边框二选一。
3. **跨端 CJK + 原生 OMML 公式**：严禁 `SimSun`（含主题 `Hans` 映射）与可变字体坍塌，避免独立用单字重 `STZhongsong`；同时写 `a:latin` + `a:ea`，中文 `spc ≤ 5%`；简单上下标用 OOXML `baseline`，复杂分式/积分/矩阵用**原生 OMML（Cambria Math，Fail-Closed 零裸 LaTeX）**。
4. **去卡片化（`≥ 50%` 无框页）+ 统一密度预算**：单页要点 **`≤ 5` 条**，主流程表 **`≤ 5 行(含表头) × 4 列`**（宽表上限 5 列，大表进附录并标 `<!-- @slide-appendix -->`）；压字数靠减法拆页，禁电报缩写与空白致谢尾页。
5. **净墨图表语义路由 + CAD 预处理**：原生图表数据驱动、零 3D、坐标系内画虚线阈值线、工期排期用甘特图而非文字表；3D/CAD 必纯白融底或透明去背，大图纸做高清局部放大。
6. **模板改写、PptxGenJS 契约与口语备注**：改现有 `.pptx`/`.potx` 须**先结构后改 XML**、用 `defusedxml.minidom`（禁 `ElementTree`）、改 `run.text`（禁 `text_frame.text =`）、整形状删除并清 `<p:timing>` 孤立 `spid`、清默认阴影（`shadow.inherit = False`）；PptxGenJS 落盘后补丁 `theme1.xml` 12 色槽、禁共享 options/shadow、设 `isTextBox: true`；基于终稿写 2–5 句**口语散文备注**（录屏自动翻页按音频 `+ 0.5s` 且禁单击动画）。

### 3. 自动化脚本硬验收（11 项全检，0 `[FAIL]`）
```bash
# 1. 调色盘预检
node "$HOME/.gemini/config/skills/slide-craft/scripts/contrast.mjs" --preset projection --fg "#1F242D" --bg "#FAF9F5"

# 2. 原生 .pptx 11 项工程与 OOXML 防修复体检（改写企业模板可加 --original <template.pptx>）
node "$HOME/.gemini/config/skills/slide-craft/scripts/lint-slides.mjs" <目标.pptx> --mode projection
```
*(暗室/纯录屏切 `--preset screen` 与 `--mode screen`；离线阅读稿按需加 `--min-body-pt 14 --max-words 180`。)*

### 4. 原生导图与有界双分辨率视觉终检（7 项必杀清单）
- **优先原生导出**：用本机 **PowerPoint / WPS 原生导出 `.pdf`** 并转 `≥ 150 dpi`（宽 `≥ 1000 px`）逐页 PNG + 4 列 Contact Sheet（LibreOffice 仅无 Office 时降级，避开 `Aptos`/`Consolas`/`Georgia` 偏移字且禁中西文手打空格）；**修改前先备份**，修出新硬缺陷即回滚。
- **全幅逐页图过 7 项必杀清单**（任 1 页命中即打回通查）：① 零爆框压边 ② 零孤字与劈断负号 ③ 零 `____`/`__X__`/`00_`/`fig_01_`/`σ_F`/裸 LaTeX ④ 零灰底裸截套娃框 ⑤ 零不可读微缩图纸 ⑥ 零分隔线/扁平卡/截图框投影且无框页 `≥ 50%` ⑦ 零字距空洞与字体坍塌。

---

## 场景路由（每次开工只加载核心 + 最多 1 个匹配场景）
- **答辩 / 技术评审**：加载 [defense-review.md](../../domains/slides/scenes/defense-review.md)
- **汇报 / 商业提案**：加载 [executive-proposal.md](../../domains/slides/scenes/executive-proposal.md)
- **发布会 / 作品展示**：加载 [keynote-showcase.md](../../domains/slides/scenes/keynote-showcase.md)
- **教学 / 技术分享**：加载 [workshop-talk.md](../../domains/slides/scenes/workshop-talk.md)
- **无卡片原语与工程工艺词典**：按需查表 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)
