# AI Design Guide（团队自主 UI / UX 设计体系 · v0.1 开发版）

> 当前处于 **v0.1 内部打磨阶段（私有仓库）**，待核心规范、多场景库、自动化门禁与代表样板全部成型后再发布 `v1.0` 并公开。

本仓库用于统一项目团队与各类 AI 助手的界面审美与工程底线：**用 6 条可机器验收的硬底线守住专业下限，用 3 维风格坐标 + 中英文工艺词典 + 分场景指南拉高表现力上限**——既摆脱紫粉霓虹（AI 味 1.0），也摆脱白灰预制菜与大屏死白空洞（AI 味 2.0）。

## 仓库结构（薄核心 + 词典 + 场景分流 + 强门禁）

| 路径 | 职责 |
| :--- | :--- |
| [UI-DESIGN-GUIDE.md](./UI-DESIGN-GUIDE.md) | **单一事实来源**：3 维风格坐标、6 条可机审工程底线、4 条自主审美创作观与真浏览器复查铁关 |
| [skills/ui-anti-slop/SKILL.md](./skills/ui-anti-slop/SKILL.md) | 精简 Agent 执行入口（4 步闭环 + 场景路由，每次只加载核心 + 最多 1 个场景） |
| [references/craft-vocabulary.md](./references/craft-vocabulary.md) | 中英文材质、光影、大屏构图、动效与零跳动加载工程词典（精准点菜，告别「写高级一点」） |
| [scenes/reading-workbench.md](./scenes/reading-workbench.md) | 场景指南：知识阅读 / 笔记 / 备考工作台（含大屏桌面氛围与可视化微件方案） |
| [scenes/marketing-showcase.md](./scenes/marketing-showcase.md) | 场景指南：产品官网 / 作品集 / 叙事展示页（水玻璃 28 法则、单动效主角、CLS=0） |
| [scenes/dashboard-tool.md](./scenes/dashboard-tool.md) | 场景指南：高密度效率工具 / 后台 / 仪表盘 |
| [scripts/contrast.mjs](./scripts/contrast.mjs) | 零依赖离线 WCAG 2.x 双层对比度验收脚本（明暗文字 ≥ 4.5:1 + 非文字控件边框 ≥ 3.0:1） |
| [scripts/lint-ui.mjs](./scripts/lint-ui.mjs) | 零依赖静态工程底线体检脚本（字号 Token、半像素、暗色防穿帮、Emoji、焦点环、减动效、双层残影等） |
| [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill) | 上游对比度算法参考许可声明（MIT） |
| [LICENSE](./LICENSE) | 本仓库 MIT 开源许可 |

## 离线自动化验收（Node 18+，零依赖）

```bash
# 1. 实测页面明暗双模式文字（>= 4.5:1）与非文字控件边框（>= 3.0:1）对比度
node scripts/contrast.mjs path/to/page.html
node scripts/contrast.mjs --fg "#524B42" --bg "#FDFCF8"
node scripts/contrast.mjs --non-text --fg "#827564" --bg "#FDFCF8"

# 2. 静态体检 6 条工程硬底线（含暗色防穿帮拦截；工具/效率类可加 --strict-no-overshoot）
node scripts/lint-ui.mjs path/to/page.html
node scripts/lint-ui.mjs path/to/page.html --strict-no-overshoot
```

## 致谢与许可说明

- 本体系核心框架与中英文规范为团队原创整理；`scripts/contrast.mjs` 的 WCAG 相对亮度与 Alpha 混合实现参考了 [dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)（MIT License），完整许可见 [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill)。
- 本仓库以 [MIT License](./LICENSE) 许可。
