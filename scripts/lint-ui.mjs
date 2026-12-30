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
  let inQuote = '';
  let inComment = false;
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (inComment) {
      buf += ch;
      if (ch === '*' && css[i + 1] === '/') {
        buf += '/';
        i += 1;
        inComment = false;
      }
      continue;
    }
    if (inQuote) {
      buf += ch;
      if (ch === '\\' && i + 1 < css.length) {
        i += 1;
        buf += css[i];
      } else if (ch === inQuote) {
        inQuote = '';
      }
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      inComment = true;
      buf += '/*';
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      buf += ch;
      continue;
    }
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

function splitSelectorList(selector) {
  const list = [];
  let cur = '';
  let pDepth = 0;
  let bDepth = 0;
  let q = '';
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (q) {
      cur += ch;
      if (ch === '\\' && i + 1 < selector.length) {
        i += 1;
        cur += selector[i];
      } else if (ch === q) {
        q = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') pDepth += 1;
    else if (ch === ')' && pDepth > 0) pDepth -= 1;
    else if (ch === '[') bDepth += 1;
    else if (ch === ']' && bDepth > 0) bDepth -= 1;
    if (ch === ',' && pDepth === 0 && bDepth === 0) {
      if (cur.trim()) list.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) list.push(cur.trim());
  return list;
}

function stripBracketsAndParens(sel) {
  let out = '';
  let pDepth = 0;
  let bDepth = 0;
  let q = '';
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i];
    if (q) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === q) q = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      continue;
    }
    if (ch === '(') {
      pDepth += 1;
      continue;
    }
    if (ch === ')') {
      if (pDepth > 0) pDepth -= 1;
      continue;
    }
    if (ch === '[') {
      bDepth += 1;
      continue;
    }
    if (ch === ']') {
      if (bDepth > 0) bDepth -= 1;
      continue;
    }
    if (pDepth === 0 && bDepth === 0) out += ch;
  }
  return out;
}

function isPureRootSelector(sel) {
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (/[\s>+~]/.test(stripBracketsAndParens(trimmed))) return false;
  return /^(?::root|html)(?:[:.[][^\s>+~]*)?$/i.test(trimmed);
}

function isManualDarkRootSelector(sel) {
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (/[\s>+~]/.test(stripBracketsAndParens(trimmed))) return false;
  if (/^(?:(?::root|html|body)?(?:\[data-theme=["']?dark["']?\]|\.dark))$/i.test(trimmed)) return true;
  if (/^(?::root|html|body)(?:\[data-theme=["']?dark["']?\]|\[data-color-scheme=["']?dark["']?\]|\.dark(?![\w-]))+$/i.test(trimmed)) {
    return true;
  }
  if (/^(?::root|html|body):has\(/i.test(trimmed) && /(?:data-theme|content|value|color-scheme)=["']?dark["']?|\.dark(?![\w-])|\bdark\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

function isMediaDarkRootSelector(sel) {
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (/[\s>+~]/.test(stripBracketsAndParens(trimmed))) return false;
  if (/^[^:]*\[data-theme=["']?light["']?\]/i.test(trimmed)) return false;
  return /^(?::root|html)(?::not\([^)]*\)|\[[^\]]*\]|\.[a-z0-9_-]+)*$/i.test(trimmed);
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
  const blocks = parseRuleBlocks(css);

  const fails = [];
  const warns = [];
  const passes = [];

  // 1. 字号 Token 与半像素检查（兼容省略末尾分号，同时校验 --fs-* 定义内的半像素）
  const stripImp = (v) => v.trim().replace(/\s*!important\s*$/i, '').trim();
  const fsTokenDefs = [...cleanCss.matchAll(/--(?:fs|text|font-size)-[\w-]+\s*:\s*([^;{}]+)(?:;|(?=\s*\}))/g)];
  const fsDecls = [...cleanCss.matchAll(/(?<![-\w])font-size\s*:\s*([^;{}]+)(?:;|(?=\s*\}))/g)].map((m) => stripImp(m[1]));
  const rawPxLiterals = fsDecls.filter((v) => /^\d+(?:\.\d+)?px$/i.test(v));
  const uniqueRawPx = [...new Set(rawPxLiterals)];
  const tokenHalfPxLiterals = [];
  for (const m of fsTokenDefs) {
    const val = stripImp(m[1]);
    for (const pm of val.matchAll(/\b(\d+\.\d+)px\b/gi)) {
      if (Number(pm[1]) % 1 !== 0) tokenHalfPxLiterals.push(`${pm[1]}px`);
    }
  }
  const halfPxLiterals = [
    ...new Set([
      ...uniqueRawPx.filter((v) => /\.\d+px$/i.test(v) && Number.parseFloat(v) % 1 !== 0),
      ...tokenHalfPxLiterals,
    ]),
  ];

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

  // 2. 禁止 transition: all（限定 [^;{}]* 防止省略尾分号时跨规则误报）
  const transAll = cleanCss.match(/(?<![-\w])transition(?:-property)?\s*:[^;{}]*\ball\b/gi) || [];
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

  // 4. Windows 中文标题宋体 / 单字重假粗体风险
  const SIMSUN_FAIL_RE = /\b(?:SimSun|NSimSun|SimSun-ExtB)\b|宋体|新宋体/i;
  const ZHONGSONG_RE = /\bSTZhongsong\b|华文中宋/i;
  const MULTI_WEIGHT_SERIF_RE = /\b(?:Noto\s+Serif\s+(?:SC|CJK\s+SC)|Source\s+Han\s+Serif(?:\s+SC)?|Songti\s+SC)\b|思源宋体/i;

  if (SIMSUN_FAIL_RE.test(cleanCss)) {
    fails.push('字体栈包含 SimSun/NSimSun/宋体：Windows 上宋体无真实粗体字重，标题会变成模糊假粗体，请移除宋体回退。');
  } else {
    passes.push('字体栈无 Windows SimSun/宋体假粗体隐患');
  }

  const zhongsongUnsafe = [];
  for (const blk of blocks) {
    for (const rawDecl of blk.decls) {
      const decl = stripCssComments(rawDecl).trim();
      const colonIdx = decl.indexOf(':');
      if (colonIdx <= 0) continue;
      const prop = decl.slice(0, colonIdx).trim();
      const val = decl.slice(colonIdx + 1).trim();
      const zm = val.match(ZHONGSONG_RE);
      if (!zm) continue;
      const before = val.slice(0, zm.index);
      if (!MULTI_WEIGHT_SERIF_RE.test(before)) {
        zhongsongUnsafe.push(`${stripCssComments(blk.selector).trim() || 'rule'} { ${prop} }`);
      }
    }
  }
  if (zhongsongUnsafe.length > 0) {
    warns.push(`字体栈将单字重 STZhongsong/华文中宋 置于多字重衬线体之前（${zhongsongUnsafe.slice(0, 3).join('；')}）：Windows 粗体会触发合成假粗体，请将其置于 Noto Serif SC / Source Han Serif SC / Songti SC 之后作为降级回退。`);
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

  const hasGlobalZeroReset = blocks.some((blk) => {
    const sels = splitSelectorList(stripCssComments(blk.selector));
    const hasUniversal = sels.some((s) => /^\*(?:::(?:before|after))?$/i.test(s));
    if (!hasUniversal) return false;
    return blk.decls.some((d) => /(?:animation|transition)-duration\s*:\s*0*\.0+1m?s\b/i.test(stripCssComments(d)));
  });

  if (!/prefers-reduced-motion/i.test(cleanCss)) {
    fails.push('缺少 @media (prefers-reduced-motion) 无障碍减弱动效适配。');
  } else if (hasGlobalZeroReset) {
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

  // 7. 禁用彩色 Emoji 当 UI 图标（反向引用 </\1> 防止嵌套标签提前截断，并覆盖 \uFE0F 变体）
  if (isHtml) {
    const uiSnippets = [...html.matchAll(/<(button|h[1-4]|summary|nav|header)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
      .map((m) => m[2].replace(/<[^>]+>/g, ''))
      .join(' ');
    const emojis = uiSnippets.match(/\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu) || [];
    if (emojis.length > 0) {
      fails.push(`在按钮/标题/导航等 UI 控件中检测到彩色 Emoji（${[...new Set(emojis)].join(' ')}），请改用矢量图标。`);
    } else {
      passes.push('UI 控件无彩色 Emoji');
    }
  }

  // 8. 暗色模式防穿帮检查（锚定根跳过，同时检查硬编码 background 与 color，兼容 CSS4 空格 rgb()）
  const hasDarkTheme =
    /prefers-color-scheme\s*:\s*dark|\[data-theme=["']?dark["']?\]|\[content=["']?dark["']?\]|\.dark(?![\w-])/i.test(cleanCss);
  if (hasDarkTheme) {
    const darkLeaks = [];
    const HARDCODED_BG_RE =
      /^(?:white|#fff(?:fff)?|#f[89a-f]f[89a-f]f[89a-f]|black|#000(?:000)?|rgb\(\s*255\s*(?:,\s*255\s*,\s*255|\s+255\s+255)\s*\)|rgb\(\s*0\s*(?:,\s*0\s*,\s*0|\s+0\s+0)\s*\))(?:\s*!important)?$/i;
    const HARDCODED_COLOR_RE =
      /^(?:white|#fff(?:fff)?|black|#000(?:000)?|rgb\(\s*255\s*(?:,\s*255\s*,\s*255|\s+255\s+255)\s*\)|rgb\(\s*0\s*(?:,\s*0\s*,\s*0|\s+0\s+0)\s*\))(?:\s*!important)?$/i;

    for (const blk of blocks) {
      const sel = stripCssComments(blk.selector).trim();
      if (!sel || /^@|^(?:from|to|\d+%)/i.test(sel)) continue;
      if (blk.context.some((c) => /@keyframes|prefers-color-scheme|forced-colors/i.test(c))) continue;
      const sels = splitSelectorList(sel);
      if (sels.length > 0 && sels.every((s) => isPureRootSelector(s))) continue;
      if (/\[data-theme=|\[content=|\.dark(?![\w-])/i.test(sel)) continue;
      for (const rawDecl of blk.decls) {
        if (/\/\*\s*@theme-fixed\s*\*\//i.test(rawDecl)) continue;
        const decl = stripCssComments(rawDecl).trim();
        const m = decl.match(/^(background(?:-color)?|color)\s*:\s*([^;]+)$/i);
        if (!m) continue;
        const prop = m[1].toLowerCase();
        const val = m[2].trim();
        const hit = prop === 'color' ? HARDCODED_COLOR_RE.test(val) : HARDCODED_BG_RE.test(val);
        if (hit) {
          darkLeaks.push(`${sel} { ${m[1]}: ${val} }`);
        }
      }
    }
    if (darkLeaks.length > 0) {
      fails.push(`暗色模式防穿帮拦截（${darkLeaks.length} 处组件硬编码白/黑底或白/黑字，绕开了主题变量）：${darkLeaks.slice(0, 4).join('；')}。请改用语义变量（若确需固定色可加 /* @theme-fixed */）。`);
    } else {
      passes.push('暗色模式无组件硬编码白/黑穿帮');
    }

    // P1 提醒 1：检测手动暗色块与 @media (prefers-color-scheme: dark) 重复定义 >= 6 个相同变量
    const manualDarkVars = new Set();
    const mediaDarkVars = new Set();
    for (const blk of blocks) {
      const sels = splitSelectorList(stripCssComments(blk.selector));
      const inDarkMedia = blk.context.some((c) => /prefers-color-scheme\s*:\s*dark/i.test(c));
      const isManual = blk.context.length === 0 && sels.some((s) => isManualDarkRootSelector(s));
      const isMedia = inDarkMedia && sels.some((s) => isMediaDarkRootSelector(s));
      if (!isManual && !isMedia) continue;
      for (const rawDecl of blk.decls) {
        const decl = stripCssComments(rawDecl).trim();
        const ci = decl.indexOf(':');
        if (ci <= 0) continue;
        const key = decl.slice(0, ci).trim();
        if (!key.startsWith('--')) continue;
        if (isManual) manualDarkVars.add(key);
        if (isMedia) mediaDarkVars.add(key);
      }
    }
    const dupDarkVars = [...manualDarkVars].filter((k) => mediaDarkVars.has(k));
    if (dupDarkVars.length >= 6) {
      warns.push(`检测到手动暗色块与 @media (prefers-color-scheme: dark) 重复定义了 ${dupDarkVars.length} 个相同 CSS 变量（如 ${dupDarkVars.slice(0, 4).join(', ')}），易双份漂移；建议由 <head> 同步脚本统一维护单一事实源 html[data-theme="dark"]。`);
    }
  }

  // P1 提醒 2：同样式表混用 overflow-x: hidden 与 position: sticky
  let hasOverflowXHidden = false;
  let hasPositionSticky = false;
  for (const blk of blocks) {
    for (const rawDecl of blk.decls) {
      const decl = stripCssComments(rawDecl).trim();
      if (/^overflow-x\s*:\s*hidden(?:\s*!important)?$/i.test(decl)) hasOverflowXHidden = true;
      if (/^position\s*:\s*(?:-webkit-)?sticky(?:\s*!important)?$/i.test(decl)) hasPositionSticky = true;
    }
  }
  if (hasOverflowXHidden && hasPositionSticky) {
    warns.push('同一样式表中同时存在 overflow-x: hidden 与 position: sticky：祖先元素的 overflow-x: hidden 会静默破坏 sticky 吸顶，建议将横向防溢出改为 overflow-x: clip。');
  }

  // P1 提醒 3：单边粗边框（2–9px）与相邻圆角（半径 > 边宽）同规则混用（斜切角缺口陷阱）
  const cornerNotchHits = [];
  const parseCornerRadiusPx = (token) => {
    const t = token.trim().replace(/\s*!important\s*$/i, '').trim();
    if (/^0(?:px|rem|em|%)?$/i.test(t)) return 0;
    const pm = t.match(/^(\d+(?:\.\d+)?)px$/i);
    if (pm) return Number.parseFloat(pm[1]);
    return Number.POSITIVE_INFINITY; // rem/%/var(--radius-*) 保守视为可能大于边宽
  };
  const edgeCornerIndices = {
    top: [0, 1],
    right: [1, 2],
    bottom: [2, 3],
    left: [0, 3],
  };
  const singleCornerIndex = {
    'border-top-left-radius': 0,
    'border-top-right-radius': 1,
    'border-bottom-right-radius': 2,
    'border-bottom-left-radius': 3,
  };
  for (const blk of blocks) {
    const thickEdges = [];
    const cornerRadii = [0, 0, 0, 0]; // [TL, TR, BR, BL]
    for (const rawDecl of blk.decls) {
      const decl = stripCssComments(rawDecl).trim();
      const em = decl.match(/^border-(top|bottom|left|right)\s*:\s*([2-9](?:\.\d+)?)px\b/i);
      if (em) {
        thickEdges.push({ edge: em[1].toLowerCase(), width: Number.parseFloat(em[2]) });
      }
      const rm = decl.match(/^border-radius\s*:\s*([^;]+)$/i);
      if (rm) {
        const horizPart = rm[1].split('/')[0].replace(/\s*!important\s*$/i, '').trim();
        const parts = horizPart.split(/\s+/).filter(Boolean);
        if (parts.length === 1) {
          const v = parseCornerRadiusPx(parts[0]);
          cornerRadii[0] = cornerRadii[1] = cornerRadii[2] = cornerRadii[3] = v;
        } else if (parts.length === 2) {
          cornerRadii[0] = cornerRadii[2] = parseCornerRadiusPx(parts[0]);
          cornerRadii[1] = cornerRadii[3] = parseCornerRadiusPx(parts[1]);
        } else if (parts.length === 3) {
          cornerRadii[0] = parseCornerRadiusPx(parts[0]);
          cornerRadii[1] = cornerRadii[3] = parseCornerRadiusPx(parts[1]);
          cornerRadii[2] = parseCornerRadiusPx(parts[2]);
        } else if (parts.length >= 4) {
          cornerRadii[0] = parseCornerRadiusPx(parts[0]);
          cornerRadii[1] = parseCornerRadiusPx(parts[1]);
          cornerRadii[2] = parseCornerRadiusPx(parts[2]);
          cornerRadii[3] = parseCornerRadiusPx(parts[3]);
        }
      }
      const cm = decl.match(/^(border-(?:top|bottom)-(?:left|right)-radius)\s*:\s*([^;]+)$/i);
      if (cm) {
        const idx = singleCornerIndex[cm[1].toLowerCase()];
        if (idx !== undefined) {
          cornerRadii[idx] = parseCornerRadiusPx(cm[2].split(/\s+/)[0]);
        }
      }
    }
    for (const te of thickEdges) {
      const [c1, c2] = edgeCornerIndices[te.edge];
      if (cornerRadii[c1] > te.width || cornerRadii[c2] > te.width) {
        cornerNotchHits.push(`${stripCssComments(blk.selector).trim() || 'rule'} (border-${te.edge})`);
        break;
      }
    }
  }
  if (cornerNotchHits.length > 0) {
    warns.push(`检测到 ${cornerNotchHits.length} 处单边粗边框与大圆角同规则混用（${cornerNotchHits.slice(0, 3).join('；')}），圆角接缝易出现斜切缺口；建议改用 overflow: hidden 内 ::before 伪元素或 inset box-shadow。`);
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

let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}
if (isMain) {
  main().catch((err) => {
    console.error(`体检脚本运行失败：${err.message}`);
    process.exit(2);
  });
}
