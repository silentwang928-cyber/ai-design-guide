# AI Design Guide（团队自主跨媒介设计体系 · v0.2 开发版）

> 当前处于 **v0.2 内部打磨阶段（私有仓库）**，待多媒介规范、场景库、自动化门禁与代表样板成型并完成全历史隐私审计后再发布 `v1.0` 公开。

本仓库是项目团队与 AI 助手共享的**单一事实来源（Single Source of Truth）**，采用 **Option-A 多媒介隔离架构**：底层用薄而统一的 [FOUNDATION.md](./FOUNDATION.md) 和 [scripts/contrast.mjs](./scripts/contrast.mjs) 守住同一工作室的审美基因，上层按媒介物理规律将 **Web UI** 与 **PPT / 演示文稿**（以及后续 `v0.2+` 的简历规范）彻底隔离，防止浏览器交互规则（焦点环、44px 热区、滚动条、悬停微交互）污染演示文稿，也防止投屏限制束缚网页表现力。

---

## 仓库结构（25 个规范化文件 · 4 个 UI 场景 + 4 个 Slides 场景）

| 路径 | 职责 |
| :--- | :--- |
| [FOUNDATION.md](./FOUNDATION.md) | **跨媒介共享视觉底座（纯叶节点）**：反廉价创作观、5–6 语义色角色、字号/字体安全、零 Emoji、1/4 缩略重心法与双门禁文化 |
| **Web / App UI 域（`domains/ui/`）** | |
| [domains/ui/GUIDE.md](./domains/ui/GUIDE.md) | UI 域核心规范：3 维风格坐标、6 条可机审 Web 工程底线、大屏氛围构图观与真浏览器复查铁关 |
| [domains/ui/craft-vocabulary.md](./domains/ui/craft-vocabulary.md) | UI 中英文材质、光影、大屏构图、视觉对齐、交互动效与零跳动加载工程词典 |
| [domains/ui/scenes/reading-workbench.md](./domains/ui/scenes/reading-workbench.md) | UI 场景：知识阅读 / 笔记 / 备考工作台 |
| [domains/ui/scenes/marketing-showcase.md](./domains/ui/scenes/marketing-showcase.md) | UI 场景：产品官网 / 作品集 / 叙事展示页 |
| [domains/ui/scenes/dashboard-tool.md](./domains/ui/scenes/dashboard-tool.md) | UI 场景：高密度效率工具 / 后台 / 仪表盘 |
| [domains/ui/scenes/agent-chat.md](./domains/ui/scenes/agent-chat.md) | UI 场景：AI Agent / 对话式工作台 |
| **PPT / Slides 演示域（`domains/slides/`）** | |
| [domains/slides/GUIDE.md](./domains/slides/GUIDE.md) | Slides 域核心规范（v0.3）：原生可编辑 `.pptx` 单轨生产、去卡片化（Cardless-First）、CAD/图纸与净墨阈值图规范、7 项全幅视觉必杀终检 |
| [domains/slides/craft-vocabulary.md](./domains/slides/craft-vocabulary.md) | Slides 6 种无卡片正排版式原语、去背展品/局部放大与数据墨水（Data-Ink）工艺词典 |
| [domains/slides/scenes/defense-review.md](./domains/slides/scenes/defense-review.md) | Slides 场景：学术答辩 / 技术架构评审（含实证附录与 CAD/图纸细则） |
| [domains/slides/scenes/executive-proposal.md](./domains/slides/scenes/executive-proposal.md) | Slides 场景：商业汇报 / 方案提案 |
| [domains/slides/scenes/keynote-showcase.md](./domains/slides/scenes/keynote-showcase.md) | Slides 场景：发布会 / 作品与产品展示 |
| [domains/slides/scenes/workshop-talk.md](./domains/slides/scenes/workshop-talk.md) | Slides 场景：技术分享 / 工作坊教学 |
| **Agent Skills（`skills/`）** | |
| [skills/manifest.json](./skills/manifest.json) | 声明式 Skill 打包清单（驱动自动同步、链接重写与跨域污染拦截） |
| [skills/ui-anti-slop/SKILL.md](./skills/ui-anti-slop/SKILL.md) | Web / 客户端 UI 执行入口（4 步闭环 + 场景路由） |
| [skills/slide-craft/SKILL.md](./skills/slide-craft/SKILL.md) | PPT / 演示文稿执行入口（v0.3 · 原生 `.pptx` 4 步闭环 + 场景路由） |
| **离线自动化门禁与同步工具（`scripts/`）** | |
| [scripts/contrast.mjs](./scripts/contrast.mjs) | 零依赖 WCAG 2.x 对比度验收（默认 Web `4.5:1 / 3.0:1`，支持 `--preset projection` / `screen`） |
| [scripts/lint-ui.mjs](./scripts/lint-ui.mjs) | 零依赖 Web UI 工程底线静态体检（字号 Token、暗色防穿帮、Emoji、焦点环、减动效、双层残影等） |
| [scripts/lint-slides.mjs](./scripts/lint-slides.mjs) | 零依赖原生 `.pptx` OOXML 工程底线体检（爆框估算、`<a:tbl>` 表格、阴影/卡片墙/空心卡、下划线占位符、对比度与 CJK 安全；兼容旧 HTML/MD 校验） |
| [scripts/install-skills.mjs](./scripts/install-skills.mjs) | 确定性 Skill 打包安装器：将仓库打包为自包含本地 Skill 并自动重写相对链接 |
| [scripts/check-links.mjs](./scripts/check-links.mjs) | 链接完整性、DAG 域隔离、纯 ASCII 文件名与本地 Skill 漂移校验器 |
| [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill) | `contrast.mjs` 上游 WCAG 算法参考许可声明（MIT） |
| [LICENSE](./LICENSE) | 本仓库 MIT 开源许可 |

> **后续规划（Roadmap）**：`domains/resume/`（A4 打印安全区、ATS 文本流解析、黑白打印对比度）预留至 `v0.2+` 按相同模式接入，复用 `FOUNDATION.md` 与 `scripts/contrast.mjs`。

---

## 本地 Skill 安装与零漂移同步（Antigravity / `.agents`）

仓库是唯一编辑入口，本地安装目录（`~/.gemini/config/skills/`）由脚本确定性生成，**切勿手改本地副本导致双边漂移**：

```bash
# 1. 打包并安装全部 Skill 到全局目录（~/.gemini/config/skills/ui-anti-slop 与 slide-craft）
node scripts/install-skills.mjs

# 2. 也可安装到单个项目工作区供团队共享
node scripts/install-skills.mjs --dest .agents/skills

# 3. 校验仓库内所有链接、DAG 域隔离与本地已安装 Skill 是否零漂移
node scripts/check-links.mjs --installed

# 仅做安装前干跑漂移检查（不写入）
node scripts/install-skills.mjs --check
```

> **Windows PowerShell 5.1 路径提示**：PowerShell 不会把未展开的 `~/` 传给 `node.exe`。在跨平台命令中统一使用双引号 `$HOME`（Windows PowerShell、Git Bash、macOS zsh、Linux bash 均通用）：
> `node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/contrast.mjs" <target>`

---

## 离线自动化验收（Node 18+，零依赖）

```bash
# Web UI 验收
node scripts/contrast.mjs path/to/page.html
node scripts/lint-ui.mjs path/to/page.html
node scripts/lint-ui.mjs path/to/page.html --strict-no-overshoot

# PPT / Slides 验收（原生 .pptx 主轨；兼兼容旧 HTML/MD）
node scripts/contrast.mjs --preset projection --fg "#1F242D" --bg "#FAF9F5"
node scripts/lint-slides.mjs path/to/deck.pptx --mode projection
node scripts/lint-slides.mjs path/to/deck.pptx --mode screen
```

---

## 隐私与内容边界（Privacy & Scope Policy）

1. **严禁入库私人与业务原稿**：本仓库只存放抽象设计规范、工艺词典、场景方法论、Skill 协议与离线 QA 脚本；**严禁**提交个人简历、答辩/课程/项目 PPT 原稿、客户提案、面试资料、含个人信息（PII）的截图或受版权限制的商用字体/Logo。
2. **默认拦截护栏**：根目录 `.gitignore` 默认拦截 `*.pptx`、`*.pdf`、`*.docx`、`*.key`、常见截图及 `scratch/`、`output/` 等目录，防止误提交进入 Git 历史。
3. **v1.0 公开前强制审计**：从私有仓库切换公开前，必须执行全历史 `git log --stat` 与敏感信息扫描，确认零个人数据残留。

---

## 第三方参考与许可卫生（Third-Party Credits & License Hygiene）

- 本体系的多媒介架构、中英文规范、工艺词典、场景指南及 `lint-ui.mjs`、`lint-slides.mjs`、`install-skills.mjs`、`check-links.mjs` 为团队原创开发，按 [MIT License](./LICENSE) 许可。
- `scripts/contrast.mjs` 的 WCAG 相对亮度与 Alpha 混合算法参考了 [dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)（MIT License），完整许可保留于 [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill)。
- 演示规范在调研阶段参考了公开开源社区的工程实践经验（包括 `anthropics/skills` Apache-2.0、`slidevjs/slidev` MIT、`zarazhangrui/frontend-slides` MIT、`alchaincyf/huashu-design` MIT、`Gabberflast/academic-pptx-skill` MIT、`minorun365/minorun-marp-skill` Apache-2.0 等）；**所有代码与规则均为原创编写，严格遵循许可边界，未从任何 AGPL / PolyForm 非商用协议仓库复制代码、模板或原文**。
