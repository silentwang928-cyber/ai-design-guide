# AI Design Guide（团队自主跨媒介设计体系）

> **当前版本**：共享底座 `Foundation v0.2` · Web UI `v0.5` · PPT / Slides `v0.4`（内部打磨私有仓库，待代表样板成型并完成全历史隐私审计后发布 `v1.0`）。

本仓库是项目团队与 AI 助手共享的**单一事实来源（Single Source of Truth）**，采用**单底座 + 多媒介隔离架构**：底层用薄而统一的 [FOUNDATION.md](./FOUNDATION.md) 与 [scripts/contrast.mjs](./scripts/contrast.mjs) 守住同一工作室的审美基因，上层按媒介物理规律将 **Web UI** 与 **PPT / 演示文稿（原生可编辑 `.pptx` 单轨）**彻底隔离，防止浏览器交互规则污染演示文稿，也防止投屏限制束缚网页表现力。

---

## 30 秒上手路径（新成员 / AI Agent 快速启动）

1. **安装本地 Skill**：在仓库根目录运行 `node scripts/install-skills.mjs`，将自包含 Skill 同步到 `~/.gemini/config/skills/{ui-anti-slop,slide-craft}`。
2. **按媒介只读 1 条链路**：做网页读 `skills/ui-anti-slop/SKILL.md` + 最多 1 个 `domains/ui/scenes/*.md`；做演示读 `skills/slide-craft/SKILL.md` + 最多 1 个 `domains/slides/scenes/*.md`。
3. **开工前 10 行定规格**：锁定 3 维风格坐标、5–6 语义色角色、5–6 档字号 Token 与视觉锚点（演示稿 `≥ 7` 页时做到 P05 先跑首检）。
4. **交付前过双硬关**：门禁 A 跑离线脚本至 0 `[FAIL]`（`contrast.mjs` + `lint-ui.mjs` / `lint-slides.mjs`）；门禁 B 跑真浏览器或原生 PowerPoint/WPS 导出 PDF 视觉复查。
5. **改规范必跑回归与三端核验**：改动本仓库任何规范或脚本后，依次执行 `node scripts/test-linters.mjs`、`node scripts/install-skills.mjs`、`node scripts/check-links.mjs --installed`。

---

## 仓库结构（4 个 UI 场景 + 4 个 Slides 场景 + 离线门禁套件）

| 路径 | 职责 |
| :--- | :--- |
| [FOUNDATION.md](./FOUNDATION.md) | **跨媒介共享视觉底座（v0.2 · 纯叶节点）**：反廉价创作观、5–6 语义色角色、字号/字体安全、零 Emoji、1/4 缩略重心法与双门禁文化 |
| [LICENSE](./LICENSE) | 本仓库 MIT 开源许可 |
| **Web / App UI 域（`domains/ui/` · v0.5）** | |
| [domains/ui/GUIDE.md](./domains/ui/GUIDE.md) | UI 域核心规范（v0.5）：「题材 → 视觉基因」强制分化（4 原型 5 维指纹 + 6 组题材三色盘）、去卡片化与发丝线、三档字重与可读下限、弹层分级选型、运行期 JS 零报错与 6 条可机审工程底线 |
| [domains/ui/craft-vocabulary.md](./domains/ui/craft-vocabulary.md) | UI 中英文材质（含 Liquid Glass 边界）、光影、6 种进阶侧栏动效词典、视觉对齐、交互动效与零跳动加载工程词典 |
| [domains/ui/scenes/reading-workbench.md](./domains/ui/scenes/reading-workbench.md) | UI 场景：知识阅读 / 笔记 / 备考工作台 |
| [domains/ui/scenes/marketing-showcase.md](./domains/ui/scenes/marketing-showcase.md) | UI 场景：画廊策展 / 作品集 / 官网展示页（去后台化、非对称大小错落构图） |
| [domains/ui/scenes/dashboard-tool.md](./domains/ui/scenes/dashboard-tool.md) | UI 场景：高密度效率工具 / 后台 / 仪表盘 |
| [domains/ui/scenes/agent-chat.md](./domains/ui/scenes/agent-chat.md) | UI 场景：AI Agent / 对话式工作台 |
| **PPT / Slides 演示域（`domains/slides/` · v0.4）** | |
| [domains/slides/GUIDE.md](./domains/slides/GUIDE.md) | Slides 域核心规范（v0.4）：原生可编辑 `.pptx` 单轨生产、去卡片化（`≥ 50%` 无框页）、模板改写与 PptxGenJS 安全契约、原生 OMML 公式、口语备注、P05 早期门禁与 7 项视觉必杀终检 |
| [domains/slides/craft-vocabulary.md](./domains/slides/craft-vocabulary.md) | Slides 无卡片正排版式原语、原生 OMML、四维模板拆分、口语备注与 OOXML 防修复工艺词典 |
| [domains/slides/scenes/defense-review.md](./domains/slides/scenes/defense-review.md) | Slides 场景：学术答辩 / 技术架构评审（含实证附录、OMML 与 CAD/图纸细则） |
| [domains/slides/scenes/executive-proposal.md](./domains/slides/scenes/executive-proposal.md) | Slides 场景：商业汇报 / 方案提案 |
| [domains/slides/scenes/keynote-showcase.md](./domains/slides/scenes/keynote-showcase.md) | Slides 场景：发布会 / 作品与产品展示 |
| [domains/slides/scenes/workshop-talk.md](./domains/slides/scenes/workshop-talk.md) | Slides 场景：技术分享 / 工作坊教学 |
| **Agent Skills（`skills/`）** | |
| [skills/manifest.json](./skills/manifest.json) | 声明式 Skill 打包清单（驱动自动同步、链接重写、孤儿清理与跨域污染拦截） |
| [skills/ui-anti-slop/SKILL.md](./skills/ui-anti-slop/SKILL.md) | Web / 客户端 UI 执行入口（v0.5 · 题材分化 4 原型 + 6 色盘 + 4 步闭环 + 场景路由） |
| [skills/slide-craft/SKILL.md](./skills/slide-craft/SKILL.md) | PPT / 演示文稿执行入口（v0.4 · 原生 `.pptx` 4 步闭环 + 场景路由） |
| **离线自动化门禁、回归测试与同步工具（`scripts/`）** | |
| [scripts/contrast.mjs](./scripts/contrast.mjs) | 零依赖 WCAG 2.x 对比度验收（默认 Web `4.5:1 / 3.0:1`、暗色实心状态块配白字含 CSS/SVG/JS 检测、分级边框门禁，支持 `--strict-borders` 与 `--preset projection` / `screen`） |
| [scripts/lint-ui.mjs](./scripts/lint-ui.mjs) | 零依赖 Web UI 工程底线、运行期 JS 静态安全（`node:vm` 语法 + 未声明自由标识符）、DOM 重复 `id`（含侧栏 `innerHTML`/`cloneNode` 克隆）与审美坏味道体检（`<12px` 核心控件字号、手机断点误藏纯图标 SVG、`range/number` 热区、JS 宽 SVG 等效字号、高频过渡控件原地更新等） |
| [scripts/lint-slides.mjs](./scripts/lint-slides.mjs) | 零依赖原生 `.pptx` 11 项 OOXML 体检（含 Check 11 PowerPoint 防修复、z-order 叠层识别、`normAutofit`、`--original` 模板基线比对；兼容旧 HTML/MD） |
| [scripts/test-linters.mjs](./scripts/test-linters.mjs) | 零依赖自动化回归测试套件（仅在 `os.tmpdir()` 合成临时夹具并在 `finally` 清理，零仓库二进制残留） |
| [scripts/install-skills.mjs](./scripts/install-skills.mjs) | 确定性 Skill 打包安装器：自动重写相对链接、检测并清理孤儿文件 |
| [scripts/check-links.mjs](./scripts/check-links.mjs) | 链接完整性、DAG 域隔离、ASCII 文件名、`node --check`、隐私/交付物护栏与本地 Skill 漂移校验器 |
| [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill) | `contrast.mjs` 上游 WCAG 算法参考许可声明（MIT） |

> **后续规划（Roadmap）**：`domains/resume/`（A4 打印安全区、ATS 文本流解析、黑白打印对比度）预留至后续版本按相同媒介隔离模式接入，复用 `FOUNDATION.md` 与 `scripts/contrast.mjs`。

---

## 本地 Skill 安装与零漂移同步（Antigravity / `.agents`）

仓库是唯一编辑入口，本地安装目录（`~/.gemini/config/skills/`）由脚本确定性生成，**切勿手改本地副本导致双边漂移**：

```bash
# 1. 运行全量脚本回归自测（纯内存/os.tmpdir，零仓库残留）
node scripts/test-linters.mjs

# 2. 打包并安装全部 Skill 到全局目录（~/.gemini/config/skills/ui-anti-slop 与 slide-craft）
node scripts/install-skills.mjs

# 3. 也可安装到单个项目工作区供团队共享
node scripts/install-skills.mjs --dest .agents/skills

# 4. 校验链接、DAG 隔离、脚本语法、隐私护栏与本地已安装 Skill 零漂移
node scripts/check-links.mjs --installed

# 仅做安装前干跑漂移检查（不写入）
node scripts/install-skills.mjs --check
```

> **Windows PowerShell 5.1 路径提示**：PowerShell 不会把未展开的 `~/` 传给 `node.exe`。在跨平台命令中统一使用双引号 `$HOME`（Windows PowerShell、Git Bash、macOS zsh、Linux bash 均通用）：
> `node "$HOME/.gemini/config/skills/ui-anti-slop/scripts/contrast.mjs" <target>`

---

## 离线自动化验收与脚本注解速查（Node 18+，零依赖）

```bash
# Web UI 验收
node scripts/contrast.mjs path/to/page.html
node scripts/contrast.mjs path/to/page.html --strict-borders
node scripts/lint-ui.mjs path/to/page.html --strict-no-overshoot

# PPT / Slides 验收（原生 .pptx 主轨；兼容旧 HTML/MD）
node scripts/contrast.mjs --preset projection --fg "#1F242D" --bg "#FAF9F5"
node scripts/lint-slides.mjs path/to/deck.pptx --mode projection
node scripts/lint-slides.mjs path/to/edited.pptx --mode projection --original path/to/template.pptx
node scripts/lint-slides.mjs path/to/deck.pptx --mode screen
```

| 脚本注解 | 生效脚本 | 权威清单位置 |
| :--- | :--- | :--- |
| `/* @contrast ... */` / `/* @contrast-only */` | `contrast.mjs` / `lint-slides.mjs` | [domains/ui/GUIDE.md](./domains/ui/GUIDE.md) · [domains/slides/GUIDE.md](./domains/slides/GUIDE.md) |
| `/* @globals ... */`、`/* @dup-id-ok */`、`/* @micro-text-ok */`、`/* @icon-hide-ok */`、`/* @dom-rebuild-ok */`、`/* @theme-fixed */` 等 | `lint-ui.mjs` | 完整 19 项定向豁免表见 [domains/ui/GUIDE.md](./domains/ui/GUIDE.md) 第四节 |
| `<!-- @slide-appendix -->` | `lint-slides.mjs` | 附录页密度豁免，细则见 [domains/slides/GUIDE.md](./domains/slides/GUIDE.md) |

---

## 隐私与内容边界（Privacy & Scope Policy）

1. **严禁入库私人与业务原稿**：本仓库只存放抽象设计规范、工艺词典、场景方法论、Skill 协议与离线 QA 脚本；**严禁**提交个人简历、答辩/课程/项目 PPT 原稿、客户提案、面试资料、含个人信息（PII）的截图或受版权限制的商用字体/Logo。
2. **默认拦截护栏**：根目录 `.gitignore` 与 `scripts/check-links.mjs` 双重拦截 `*.pptx`、`*.pdf`、`*.docx`、常见截图与本机用户绝对路径泄露。
3. **v1.0 公开前强制审计**：从私有仓库切换公开前，必须执行全历史 `git log --stat` 与敏感信息扫描，确认零个人数据残留。

---

## 第三方参考与许可卫生（Third-Party Credits & License Hygiene）

- 本体系的多媒介架构、中英文规范、工艺词典、场景指南及 `lint-ui.mjs`、`lint-slides.mjs`、`test-linters.mjs`、`install-skills.mjs`、`check-links.mjs` 均为团队原创 clean-room 编写，按 [MIT License](./LICENSE) 许可。
- `scripts/contrast.mjs` 的 WCAG 相对亮度与 Alpha 混合算法参考了 [dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)（MIT License），完整许可保留于 [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill)。
- 演示工程规范与 Check 11 防修复规则清单在调研阶段参考了宽松开源协议社区的公开工程经验（包括 [anthropics/skills](https://github.com/anthropics/skills) `skills/pptx` Apache-2.0、[hugohe3/ppt-master](https://github.com/hugohe3/ppt-master) MIT、[zarazhangrui/frontend-slides](https://github.com/zarazhangrui/frontend-slides) MIT、[slidevjs/slidev](https://github.com/slidevjs/slidev) MIT 等）；**全部代码与中文规范均为独立原创撰写，严守许可边界，未从任何 AGPL-3.0 或闭源专有协议仓库复制代码、提示词模板或原文**。
