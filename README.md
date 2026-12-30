# AI Design Guide（UI/UX 设计规范与去 AI 味指南）

供项目团队与各类 AI Assistant（如网页版 Gemini、DSH / DeepSeek Harness 等）统一查阅的设计规范仓库，用于对齐界面审美克制、去 AI 味工程红线与可访问性验收口径。

## 文件说明

| 文件路径 | 用途 |
| :--- | :--- |
| [UI-DESIGN-GUIDE.md](./UI-DESIGN-GUIDE.md) | **核心阅读入口**：风格分流原则、4 步设计工作流、20 条去 AI 味硬红线、Apple HIG 精华底线与交付核对表 |
| [skills/ui-anti-slop/SKILL.md](./skills/ui-anti-slop/SKILL.md) | 可直接放入 Agent 全局/项目 skills/ 目录复用的标准 Skill 文件 |
| [scripts/contrast.mjs](./scripts/contrast.mjs) | 零依赖离线 Node.js 脚本，用于实测 WCAG 2.x 文字对比度（要求 ≥ 4.5:1） |
| [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill) | scripts/contrast.mjs 对应的上游 MIT 开源许可声明 |

## 快速使用

- **网页版 Gemini**：直接将本仓库或 [UI-DESIGN-GUIDE.md](https://raw.githubusercontent.com/silentwang928-cyber/ai-design-guide/main/UI-DESIGN-GUIDE.md) 附在提示词中，要求其严格按指南输出设计方案或 Canvas 原型。
- **DSH（本地 Agent）**：直接读取本仓库或本机 ~/.gemini/config/skills/ui-anti-slop/，交付前端代码前运行离线脚本实测对比度：
  `ash
  node scripts/contrast.mjs --fg "#1d1d1f" --bg "#f5f5f7"
  node scripts/contrast.mjs path/to/your.css
  `

## 第三方许可说明

- scripts/contrast.mjs 源自 [dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)（MIT License, Copyright (c) 2026 Peilin Wu），完整许可文本见 [scripts/LICENSE.apple-design-skill](./scripts/LICENSE.apple-design-skill)。
- 本仓库**不包含** Apple 官方 HIG 原文抓取页面，所有设计原则均以原创摘要方式整理。