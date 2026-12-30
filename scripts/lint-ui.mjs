#!/usr/bin/env node
/**
 * lint-ui.mjs — 团队自主 UI 工程硬底线静态体检脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node scripts/lint-ui.mjs <file.html|file.css> [--strict-no-overshoot]
 *
 * 自动检查 6 条可机器验收的硬底线：
 *   1. 字号 Token 纪律：禁止裸写半像素字号、禁止绕开变量随手散写过多裸字号、禁止内联 style="font-size:..."
 *   2. 禁止 transition: all
 *   3. 禁止双层透明文字叠影残影模式（.ghost-layer）
 *   4. 中文标题字体栈避开 Windows SimSun 假粗体
 *   5. 无障碍与减动效底线：保留 :focus-visible、禁用全局 0.01ms 粗暴禁动效、检查 prefers-reduced-motion、检查 tablist 语义
 *   6. 滚动稳位（scrollbar-gutter / overscroll-behavior）与禁用 Emoji 当 UI 图标
 *   7. 暗色模式防穿帮：存在暗色主题时，拦截组件/弹窗内裸写 white / #fff / #000 背景绕过主题变量
 *
 * 任一 [FAIL] 硬失败时退出码为 1；[WARN] 提醒不阻塞但须人工复核。
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function extractParts(source, filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.css')) return { isHtml: false, css: source, html: '', js: '' };
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm') || /<html\b|<style\b[^>]*>[\s\S]*?<\/style>/i.test(source);
  if (!isHtml) return { isHtml: false, css: source, html: '', js: '' };
  const cssParts = [];
  for (const m of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) cssParts.push(m[1]);
  const jsParts = [];
  for (const m of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) jsParts.push(m[1]);
  const htmlOnly = source
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return { isHtml: true, css: cssParts.join('\n'), html: htmlOnly, js: jsParts.join('\n') };
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseRuleBlocks(css) {
  const stack = [];
  const out = [];
  let buf = '';
  for (const ch of css) {
    if (ch === '{') {
      stack.push({ prelude: buf.trim(), decls: [] });
      buf = '';
    } else if (ch === ';') {
      if (stack.length) stack[stack.length - 1].decls.push(buf);
      buf = '';
    } else if (ch === '}') {
      if (stack.length) {
        const frame = stack.pop();
        if (buf.trim()) frame.decls.push(buf);
        out.push({
          context: stack.map((f) => f.prelude.replace(/\s+/g, ' ')),
          selector: frame.prelude.replace(/\s+/g, ' '),
          decls: frame.decls.map((d) => d.trim()).filter(Boolean),
        });
      }
      buf = '';
    } else {
      buf += ch;
    }
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const strictNoOvershoot = argv.includes('--strict-no-overshoot');
  const file = argv.find((a) => !a.startsWith('-'));
  if (!file || argv.includes('-h') || argv.includes('--help')) {
    console.log('用法：node scripts/lint-ui.mjs <file.html|file.css> [--strict-no-overshoot]');
    process.exit(file ? 0 : 2);
  }

  const raw = await readFile(file, 'utf8');
  const { isHtml, css, html, js } = extractParts(raw, file);
  const cleanCss = stripCssComments(css);

  const fails = [];
  const warns = [];
  const passes = [];

  // 1. 字号 Token 与半像素检查
  const fsTokenDefs = [...cleanCss.matchAll(/--(?:fs|text|font-size)-[\w-]+\s*:\s*([^;]+);/g)];
  const fsDecls = [...cleanCss.matchAll(/\bfont-size\s*:\s*([^;{}]+);/g)].map((m) => m[1].trim());
  const rawPxLiterals = fsDecls.filter((v) => /^\d+(?:\.\d+)?px$/i.test(v));
  const uniqueRawPx = [...new Set(rawPxLiterals)];
  const halfPxLiterals = uniqueRawPx.filter((v) => /\.\d+px$/i.test(v));

  if (halfPxLiterals.length > 0) {
    fails.push(`字号出现散装小数/半像素值（${halfPxLiterals.length} 处）：${halfPxLiterals.join(', ')}。请收敛为整数或 rem 的 CSS 字号 Token。`);
  } else {
    passes.push('无散装半像素 font-size');
  }

  if (fsTokenDefs.length === 0 && uniqueRawPx.length > 6) {
    fails.push(`未定义 --fs-* / --text-* 字号变量，且 CSS 中裸写了 ${uniqueRawPx.length} 种像素字号：${uniqueRawPx.join(', ')}。`);
  } else if (uniqueRawPx.length > 3) {
    warns.push(`CSS 中仍有 ${uniqueRawPx.length} 种未走变量的裸像素字号（${uniqueRawPx.join(', ')}），建议统一收进字号 Token。`);
  } else {
    passes.push(`字号阶梯变量化良好（定义 ${fsTokenDefs.length} 档 Token，裸像素字号 ${uniqueRawPx.length} 种）`);
  }

  // 检查 HTML 与 JS 模板中的内联 style="...font-size:..."
  const inlineFsMatches = [...(html + '\n' + js).matchAll(/style\s*=\s*["'][^"']*font-size\s*:[^"']*["']/gi)];
  if (inlineFsMatches.length > 0) {
    fails.push(`发现 ${inlineFsMatches.length} 处内联 style="...font-size:..."（绕开了 CSS 字号变量），请改为 CSS class。`);
  } else {
    passes.push('无内联 style font-size 绕开变量');
  }

  // 2. 禁止 transition: all
  const transAll = cleanCss.match(/transition(?:-property)?\s*:[^;]*\ball\b/gi) || [];
  if (transAll.length > 0) {
    fails.push(`发现 ${transAll.length} 处 transition: all，必须显式列出具体动画属性。`);
  } else {
    passes.push('无 transition: all');
  }

  // 3. 禁止双层透明文字叠影
  if (/\.ghost-layer\b/.test(cleanCss)) {
    fails.push('检测到 .ghost-layer 双层残影样式，高对比文字叠压滑动易产生严重拖影，请改为单层顺序交接。');
  } else {
    passes.push('无双层叠影 (.ghost-layer)');
  }

  // 4. Windows 中文标题宋体假粗体风险
  if (/\bSimSun\b/i.test(cleanCss)) {
    fails.push('字体栈包含 SimSun：Windows 上宋体无真实粗体字重，标题会变成模糊假粗体，请移除 SimSun 回退。');
  } else {
    passes.push('字体栈无 Windows SimSun 假粗体隐患');
  }

  // 5. 无障碍与减动效底线
  if (!/:focus-visible\b/.test(cleanCss)) {
    fails.push('缺少 :focus-visible 键盘焦点环样式。');
  } else {
    passes.push('已定义 :focus-visible 焦点环');
  }

  const bareOutlineNone = cleanCss.match(/outline\s*:\s*(?:none|0)\b/gi) || [];
  if (bareOutlineNone.length > 0) {
    warns.push(`检测到 ${bareOutlineNone.length} 处 outline: none/0，请确认已提供对比度 >= 3:1 的替代焦点指示。`);
  }

  if (!/prefers-reduced-motion/i.test(cleanCss)) {
    fails.push('缺少 @media (prefers-reduced-motion) 无障碍减弱动效适配。');
  } else if (/\*\s*,\s*\*::before[\s\S]{0,120}0\.01ms/i.test(cleanCss)) {
    fails.push('检测到全局 * { duration: 0.01ms !important } 粗暴重置，请改为在 @media (prefers-reduced-motion: no-preference) 中按需包裹空间动效。');
  } else {
    passes.push('已精细适配 prefers-reduced-motion');
  }

  if (isHtml && /role=["']tablist["']/i.test(html)) {
    const hasTabpanel = /role=["']tabpanel["']/i.test(html + js);
    const hasArrowTab = /ArrowLeft|ArrowRight/.test(js);
    if (!hasTabpanel) {
      warns.push('使用了 role="tablist"，但未检测到配对的 role="tabpanel" 语义关联。');
    } else if (!hasArrowTab) {
      warns.push('使用了 role="tablist"，请确认支持键盘方向键在选项卡间切换。');
    } else {
      passes.push('tablist 与 tabpanel 语义完整');
    }
  }

  // 6. 滚动稳位与防滚穿
  if (!/scrollbar-gutter\s*:\s*stable/i.test(cleanCss)) {
    warns.push('未检测到 scrollbar-gutter: stable，内容高度变化时可能出现滚动条挤歪页面。');
  } else {
    passes.push('已配置 scrollbar-gutter: stable');
  }
  if (!/overscroll-behavior\s*:\s*(?:contain|none)/i.test(cleanCss)) {
    warns.push('未检测到 overscroll-behavior: contain/none，弹窗或侧栏滚动可能穿透主页面。');
  } else {
    passes.push('已配置 overscroll-behavior 防滚动穿透');
  }

  // 7. 禁用彩色 Emoji 当 UI 图标（仅扫描交互控件与标题标签内的文本）
  if (isHtml) {
    const uiSnippets = [...html.matchAll(/<(?:button|h[1-4]|summary|nav|header)[^>]*>([\s\S]*?)<\/(?:button|h[1-4]|summary|nav|header)>/gi)]
      .map((m) => m[1].replace(/<[^>]+>/g, ''))
      .join(' ');
    const emojis = uiSnippets.match(/\p{Emoji_Presentation}/gu) || [];
    if (emojis.length > 0) {
      fails.push(`在按钮/标题/导航等 UI 控件中检测到彩色 Emoji（${[...new Set(emojis)].join(' ')}），请改用矢量图标。`);
    } else {
      passes.push('UI 控件无彩色 Emoji');
    }
  }

  // 8. 暗色模式防穿帮检查（页面支持暗色时，检测组件/弹窗内裸写纯白/纯黑背景绕过主题变量）
  const hasDarkTheme =
    /prefers-color-scheme\s*:\s*dark|\[data-theme=["']?dark["']?\]|\[content=["']?dark["']?\]|\.dark\b/i.test(cleanCss);
  if (hasDarkTheme) {
    const darkLeaks = [];
    for (const blk of parseRuleBlocks(css)) {
      const sel = blk.selector.replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!sel || /^:root\b|^html\b|^@|^(?:from|to|\d+%)/i.test(sel)) continue;
      if (blk.context.some((c) => /@keyframes|prefers-color-scheme|forced-colors/i.test(c))) continue;
      if (/\[data-theme=|\[content=|\.dark\b/i.test(sel)) continue;
      for (const rawDecl of blk.decls) {
        if (/\/\*\s*@theme-fixed\s*\*\//i.test(rawDecl)) continue;
        const decl = rawDecl.replace(/\/\*[\s\S]*?\*\//g, '').trim();
        const m = decl.match(/^(background(?:-color)?)\s*:\s*([^;]+)$/i);
        if (!m) continue;
        const val = m[2].trim().toLowerCase();
        if (/^(?:white|#fff(?:fff)?|#f[89a-f]f[89a-f]f[89a-f]|black|#000(?:000)?|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))(?:\s*!important)?$/i.test(val)) {
          darkLeaks.push(`${sel} { ${m[1]}: ${m[2].trim()} }`);
        }
      }
    }
    if (darkLeaks.length > 0) {
      fails.push(`暗色模式防穿帮拦截（${darkLeaks.length} 处组件硬编码白/黑背景，绕开了主题变量）：${darkLeaks.slice(0, 4).join('；')}。请改用语义表面变量（若确需固定色可加 /* @theme-fixed */）。`);
    } else {
      passes.push('暗色模式无组件硬编码白/黑底穿帮');
    }
  }

  // 9. 过冲动效提示（按产品性格决定，--strict-no-overshoot 时升级为硬失败）
  const overshootHits = [];
  for (const m of cleanCss.matchAll(/linear\(([^)]+)\)/g)) {
    const nums = m[1].match(/(?<![%\d.])\d+\.\d+/g) || [];
    if (nums.some((n) => parseFloat(n) > 1.001)) overshootHits.push(`linear(${m[1].slice(0, 36)}...)`);
  }
  for (const m of cleanCss.matchAll(/scale\s*:\s*(\d+\.\d+)|scale\(\s*(\d+\.\d+)\s*\)/g)) {
    const val = parseFloat(m[1] || m[2]);
    if (val > 1.01) overshootHits.push(`scale(${val})`);
  }
  if (overshootHits.length > 0) {
    const msg = `检测到 ${overshootHits.length} 处超调/放大过冲（${overshootHits.join('；')}）：若为效率/工具界面建议改为无过冲收敛；若为消费/趣味产品请确认刻意设计。`;
    if (strictNoOvershoot) fails.push(msg);
    else warns.push(msg);
  } else {
    passes.push('无意外动效过冲');
  }

  // 输出报告
  console.log(`\nUI 工程底线体检：${file}`);
  console.log('----------------------------------------');
  for (const p of passes) console.log(`  [通过] ${p}`);
  for (const w of warns) console.log(`  [提醒] ${w}`);
  for (const f of fails) console.log(`  [失败] ${f}`);
  console.log('----------------------------------------');
  console.log(`汇总：通过 ${passes.length} 项，提醒 ${warns.length} 项，失败 ${fails.length} 项。`);
  process.exit(fails.length > 0 ? 1 : 0);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`体检脚本运行失败：${err.message}`);
    process.exit(2);
  });
}
