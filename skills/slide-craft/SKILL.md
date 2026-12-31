---
name: slide-craft
description: >-
  Team-owned presentation and PPT design system (v0.4): native editable .pptx engineering,
  projection-safe typography and contrast floors, cardless-first editorial layouts, native OMML
  math & template protocols, CAD/chart hygiene, scene playbooks, and 11-check OOXML repair lint.
  Use whenever planning, designing, building, editing, or reviewing PowerPoint (.pptx) or Keynote decks.
---

# 团队自主演示 / PPT 设计与验收协议（v0.4 · 原生 `.pptx` 执行入口）

> **单一事实来源（SSOT）**：跨媒介基因见 [FOUNDATION.md](../../FOUNDATION.md)，全部原生 `.pptx` 工程底线、模板改写契约、OMML 公式与 PptxGenJS 协议唯一定义于 [GUIDE.md](../../domains/slides/GUIDE.md)，无卡片版式与工艺词典见 [craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)。**严格隔离 Web 交互规则，原生可编辑 `.pptx`（+ 原生导出 `.pdf`）为唯一主轨。**

---

## 4 步执行闭环

### 1. 动工前 10 行《设计规格》+ P05 早期门禁
1. **环境、模式与尺寸**：锁定亮室投影 / 暗室大屏、现场口述版 / 离线自读版，16:9 `LAYOUT_WIDE`（`13.333×7.5 in`）。
2. **3 维坐标 + 角色 Token**：叙事张力 / 信息密度 / 视觉表现 + 5–6 语义色角色 + 5 档字号 Token（现场正文 `≥ 18 pt`，阅读稿/表 `≥ 14 pt`，禁 `< 10 pt`）。
3. **素材优先 + 幽灵大纲 + P05 首检**：先验图片/CAD 素材再过 Action Title 幽灵大纲；总页数 **`≥ 7` 页时做到 P05 即停下首检校准方法**。

### 2. 制作期 6 条底线索引（细则以 `GUIDE.md` 为准）
1. **安全区与防爆框**：左右与上缘 `≥ 4.5%`、避底部 `10%` 危险带；定高容器留 `≥ 20–25%` 垂直余量。
2. **投屏对比度与零装饰阴影**：亮室文字 `≥ 5.5:1`（推荐 `≥ 7.0:1`），框线 `≥ 3.0:1`；严禁分隔线/扁平卡/截图框加投影。
3. **跨端 CJK 与原生 OMML**：禁 `SimSun`（含主题 `Hans`）与单字重假粗体；复杂公式用原生 OMML（零裸 LaTeX）。
4. **去卡片化与密度预算**：无框页 **`≥ 50%`**；单页要点 `≤ 5`、主流程表 `≤ 5 行 × 4 列`（大表进附录并标 `<!-- @slide-appendix -->`）。
5. **净墨图表与 CAD 预处理**：零 3D、阈值线画进坐标系、工期用甘特图；3D/CAD 纯白融底或去背，大图纸局部高清放大。
6. **模板改写、PptxGenJS 契约与口语备注**：遵循 `GUIDE.md` 的 `defusedxml.minidom` / `run.text` / 清孤立 `spid` / `theme1.xml` 12 色槽补丁与终稿 2–5 句口语散文备注协议。

### 3. 自动化脚本硬验收（11 项全检，0 `[FAIL]`）
```bash
# 1. 调色盘预检
node "$HOME/.gemini/config/skills/slide-craft/scripts/contrast.mjs" --preset projection --fg "#1F242D" --bg "#FAF9F5"

# 2. 原生 .pptx 11 项工程与 OOXML 防修复体检（改写企业模板可加 --original <template.pptx>）
node "$HOME/.gemini/config/skills/slide-craft/scripts/lint-slides.mjs" <目标.pptx> --mode projection
```
*(暗室/录屏切 `--preset screen` 与 `--mode screen`；离线阅读稿按需加 `--min-body-pt 14 --max-words 180`。)*

### 4. 原生导图与 7 项必杀终检
- **优先本机 PowerPoint / WPS 原生导出 `.pdf`** 并转 `≥ 150 dpi`（宽 `≥ 1000 px`）逐页 PNG + 4 列 Contact Sheet；**修改前先备份**，修出新缺陷即回滚。
- **7 项必杀清单**（任 1 页命中即打回通查）：① 零爆框压边 ② 零孤字与劈断负号 ③ 零占位符/编号泄露/裸 LaTeX ④ 零灰底裸截套娃框 ⑤ 零不可读微缩图纸 ⑥ 零装饰投影且无框页 `≥ 50%` ⑦ 零字距空洞与字体坍塌。

---

## 场景路由（每次只加载 `FOUNDATION + GUIDE + 最多 1 个匹配场景`）
- **答辩 / 技术评审**：[defense-review.md](../../domains/slides/scenes/defense-review.md)
- **汇报 / 商业提案**：[executive-proposal.md](../../domains/slides/scenes/executive-proposal.md)
- **发布会 / 作品展示**：[keynote-showcase.md](../../domains/slides/scenes/keynote-showcase.md)
- **教学 / 技术分享**：[workshop-talk.md](../../domains/slides/scenes/workshop-talk.md)
- **无卡片原语与工程工艺词典（按需查表）**：[craft-vocabulary.md](../../domains/slides/craft-vocabulary.md)
