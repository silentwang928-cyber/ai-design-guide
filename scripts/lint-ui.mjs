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
 *   8. Token 语义角色隔离：拦截将 *-ink 前景色变量直接用作 background/background-color
 *   9. 深色表面明暗倒挂：检测 --surface-soft 亮于 --surface 时激活态/悬停态反而变暗的反直觉分层
 *  10. 行内排版守恒：拦截行内代码/强调词无条件 white-space: nowrap 及遮盖态切换 inline-block 叠字
 *  11. 响应式结构完整性：Grid 槽位闭合、@container/@media 排序栏配对、SVG 窄屏字号、小屏热区与裸 checkbox
 *  12. 渐进增强与状态同步：animation-timeline 减动效 JS 漏判、:target-current 缺少 [aria-current="true"]
 *  13. 交互零位移与受控输入防抢焦点：交互表格缺失 table-layout: fixed、主面板切页动画滥用 translateY、input 事件内 Math.max 覆写输入框值、主区顶部横幅插拔提醒
 *
 * 任一 [FAIL] 硬失败时退出码为 1；[WARN] 提醒不阻塞但须人工复核。
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { themeVars, resolveColor, luminance, composite } from './contrast.mjs';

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

function parseLengthPx(raw) {
  if (!raw) return null;
  const s = String(raw).trim().replace(/\s*!important\s*$/i, '').trim();
  const px = s.match(/^(-?\d+(?:\.\d+)?)px$/i);
  if (px) return Number.parseFloat(px[1]);
  const rem = s.match(/^(-?\d+(?:\.\d+)?)rem$/i);
  if (rem) return Number.parseFloat(rem[1]) * 16;
  return null;
}

function getDeclMap(blk) {
  const map = new Map();
  for (const rawDecl of blk.decls) {
    const hasFixed = /\/\*\s*@(?:theme-fixed|ink-as-bg|inline-nowrap|table-auto|reading-transition)\s*\*\//i.test(rawDecl);
    const decl = stripCssComments(rawDecl).trim();
    const ci = decl.indexOf(':');
    if (ci <= 0) continue;
    const prop = decl.slice(0, ci).trim().toLowerCase();
    const val = decl.slice(ci + 1).trim();
    map.set(prop, { val, hasFixed, raw: rawDecl });
  }
  return map;
}

function stripJsCommentsKeepAnnotations(js) {
  let out = '';
  let quote = '';
  for (let i = 0; i < js.length; i += 1) {
    const ch = js[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < js.length) {
        i += 1;
        out += js[i];
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && js[i + 1] === '/') {
      const nl = js.indexOf('\n', i + 2);
      const end = nl === -1 ? js.length : nl;
      const comment = js.slice(i, end);
      out += /@clamp-on-input-ok/i.test(comment) ? comment : ' ';
      i = end - 1;
      continue;
    }
    if (ch === '/' && js[i + 1] === '*') {
      const close = js.indexOf('*/', i + 2);
      const end = close === -1 ? js.length : close + 2;
      const comment = js.slice(i, end);
      out += /@clamp-on-input-ok/i.test(comment) ? comment : ' ';
      i = end - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function extractBalancedSlice(str, openIdx, openChar = '{', closeChar = '}') {
  let depth = 0;
  let quote = '';
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return { body: str.slice(openIdx, i + 1), end: i + 1 };
    }
  }
  return null;
}

function findNamedFunctionBody(js, fnName) {
  const esc = escapeRegExp(fnName);
  const declRe = new RegExp(`function\\s+${esc}\\s*\\(\\s*([A-Za-z_$][\\w$]*)?[^)]*\\)\\s*\\{`, 'g');
  const dm = declRe.exec(js);
  if (dm) {
    const braceIdx = dm.index + dm[0].length - 1;
    const sliced = extractBalancedSlice(js, braceIdx, '{', '}');
    if (sliced) return { eventParam: dm[1] || '', body: sliced.body };
  }
  const exprRe = new RegExp(
    `(?:const|let|var)\\s+${esc}\\s*=\\s*(?:async\\s+)?(?:function\\s*\\(\\s*([A-Za-z_$][\\w$]*)?[^)]*\\)\\s*|(?:\\(\\s*([A-Za-z_$][\\w$]*)?[^)]*\\)|([A-Za-z_$][\\w$]*))\\s*=>\\s*)\\{`,
    'g',
  );
  const em = exprRe.exec(js);
  if (em) {
    const braceIdx = em.index + em[0].length - 1;
    const sliced = extractBalancedSlice(js, braceIdx, '{', '}');
    if (sliced) return { eventParam: em[1] || em[2] || em[3] || '', body: sliced.body };
  }
  return null;
}

function extractInputEventHandlers(rawJs) {
  const js = stripJsCommentsKeepAnnotations(rawJs);
  const handlers = [];
  const bindingPatterns = [
    /(?:([A-Za-z_$][\w$]*)\s*\.\s*)?addEventListener\s*\(\s*['"]input['"]\s*,\s*/g,
    /([A-Za-z_$][\w$]*)\s*\.\s*oninput\s*=\s*/g,
  ];

  for (const re of bindingPatterns) {
    for (const m of js.matchAll(re)) {
      const receiver = m[1] || '';
      const after = js.slice((m.index ?? 0) + m[0].length);
      const fnMatch = after.match(
        /^(?:async\s+)?(?:function(?:\s+[A-Za-z_$][\w$]*)?\s*\(\s*([A-Za-z_$][\w$]*)?[^)]*\)\s*|(?:\(\s*([A-Za-z_$][\w$]*)?[^)]*\)|([A-Za-z_$][\w$]*))\s*=>\s*)/,
      );
      if (fnMatch) {
        const eventParam = fnMatch[1] || fnMatch[2] || fnMatch[3] || '';
        const bodyStartInJs = (m.index ?? 0) + m[0].length + fnMatch[0].length;
        if (js[bodyStartInJs] === '{') {
          const sliced = extractBalancedSlice(js, bodyStartInJs, '{', '}');
          if (sliced) handlers.push({ receiver, eventParam, body: sliced.body });
        } else {
          const rest = js.slice(bodyStartInJs);
          const endMatch = rest.search(/[;\n)]/);
          const body = endMatch === -1 ? rest : rest.slice(0, endMatch);
          handlers.push({ receiver, eventParam, body });
        }
        continue;
      }
      // 具名函数引用：addEventListener('input', onQpsInput) / el.oninput = onQpsInput
      const refMatch = after.match(/^([A-Za-z_$][\w$]*)\s*(?:[),;\n]|$)/);
      if (refMatch) {
        const resolved = findNamedFunctionBody(js, refMatch[1]);
        if (resolved) {
          handlers.push({ receiver, eventParam: resolved.eventParam, body: resolved.body });
        }
      }
    }
  }
  return handlers;
}

function extractMaxWidthFromContext(context) {
  let minFound = null;
  for (const c of context) {
    const m = c.match(/max-width\s*:\s*([\d.]+)(px|rem)/i);
    if (m) {
      const val = m[2].toLowerCase() === 'rem' ? Number.parseFloat(m[1]) * 16 : Number.parseFloat(m[1]);
      if (minFound === null || val < minFound) minFound = val;
    }
  }
  return minFound;
}

function extractContainerMaxWidth(context) {
  for (const rawC of context) {
    const c = stripCssComments(rawC).trim();
    if (!/^@container\b/i.test(c)) continue;
    const m1 = c.match(/max-width\s*:\s*([\d.]+)px/i);
    if (m1) return Number.parseFloat(m1[1]);
    const m2 = c.match(/width\s*<=?\s*([\d.]+)px/i);
    if (m2) return Number.parseFloat(m2[1]);
  }
  return null;
}

function getDarkLum(val, darkVars) {
  if (!val || !darkVars) return null;
  const cleaned = val.replace(/\s*!important\s*$/i, '').trim();
  if (/^(?:transparent|none|inherit|initial|unset)$/i.test(cleaned)) return null;
  const c = resolveColor(cleaned, darkVars);
  if (!c || c.a < 0.85) return null;
  const eff = c.a < 1 ? composite(c, { r: 18, g: 17, b: 15, a: 1 }) : c;
  return luminance(eff);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  // ==================== 新增机械化门禁规则（源自 3 轮跨题材盲测） ====================

  // 10. Token 语义角色隔离：拦截将 *-ink 前景色变量直接用作 background / background-color
  const inkBgFails = [];
  const inkBgWarns = [];
  for (const blk of blocks) {
    const sel = stripCssComments(blk.selector).trim();
    if (!sel || /^@|^(?:from|to|\d+%)/i.test(sel)) continue;
    const declMap = getDeclMap(blk);
    const bgDecl = declMap.get('background-color') || declMap.get('background');
    if (!bgDecl || bgDecl.hasFixed) continue;
    const inkVarMatch = bgDecl.val.match(/var\(\s*(--[\w-]*ink(?:-\d+)?)\b/i);
    if (!inkVarMatch) continue;
    const w = parseLengthPx(declMap.get('width')?.val);
    const h = parseLengthPx(declMap.get('height')?.val);
    const isThinDecorativeBar =
      (/::(?:before|after)\b/i.test(sel) || (w !== null && w <= 4) || (h !== null && h <= 4)) &&
      !/checkbox|radio|btn|button|badge|chip|card|tag|pill|panel|dialog/i.test(sel);
    if (isThinDecorativeBar) {
      inkBgWarns.push(`${sel} { ${inkVarMatch[1]} }`);
    } else {
      inkBgFails.push(`${sel} { background: var(${inkVarMatch[1]}) }`);
    }
  }
  if (inkBgFails.length > 0) {
    fails.push(`Token 语义角色越界（${inkBgFails.length} 处将 *-ink 前景色变量用作背景，暗色下易跌至低对比不可见）：${inkBgFails.slice(0, 4).join('；')}。请改用实心状态色/强调色（确属固定色请加 /* @theme-fixed */）。`);
  } else {
    passes.push('Token 语义角色隔离良好（无 *-ink 前景色误作背景）');
  }
  if (inkBgWarns.length > 0) {
    warns.push(`检测到 ${inkBgWarns.length} 处装饰细条/伪元素使用 *-ink 作填充色（${inkBgWarns.slice(0, 3).join('；')}），建议语义上改用 --*-bar / --accent-indicator。`);
  }

  // 11. 深色模式表面明暗倒挂检查（L(--surface-soft) > L(--surface)）
  const parsedThemes = themeVars(css);
  const darkVars = parsedThemes.dark;
  if (darkVars && darkVars['--surface'] && darkVars['--surface-soft']) {
    const lumSurface = getDarkLum(darkVars['--surface'], darkVars);
    const lumSoft = getDarkLum(darkVars['--surface-soft'], darkVars);
    const darkInversions = [];
    const darkHoverWarnings = [];

    // 收集暗色有效背景的规则映射
    const bgRules = [];
    for (const blk of blocks) {
      const sel = stripCssComments(blk.selector).trim();
      if (!sel || /^@|^(?:from|to|\d+%)/i.test(sel)) continue;
      if (blk.context.some((c) => /@keyframes|forced-colors/i.test(c))) continue;
      if (/^:root\b|^html\[data-theme=/i.test(sel)) continue;
      const declMap = getDeclMap(blk);
      const bgDecl = declMap.get('background-color') || declMap.get('background');
      if (!bgDecl) continue;
      const bgVal = bgDecl.val;
      const varRef = bgVal.match(/^var\(\s*(--[\w-]+)\s*\)/i)?.[1] || null;
      const lum = getDarkLum(bgVal, darkVars);
      if (lum === null) continue;
      for (const s of splitSelectorList(sel)) {
        bgRules.push({ sel: s, bgVal, varRef, lum, context: blk.context });
      }
    }

    if (lumSurface !== null && lumSoft !== null && lumSoft > lumSurface + 0.002) {
      // 11a) 静息 --surface-soft -> :hover 变暗至更暗表面（如 --surface）
      const restingBySel = new Map();
      for (const r of bgRules) {
        if (!/:hover\b/i.test(r.sel)) {
          restingBySel.set(r.sel, r);
        }
      }
      for (const r of bgRules) {
        if (!/:hover\b/i.test(r.sel)) continue;
        const baseSel = r.sel.replace(/:hover\b/gi, '').replace(/:not\([^)]*\)/gi, '').trim();
        const rest = restingBySel.get(baseSel);
        if (rest && r.lum < rest.lum - 0.002) {
          darkInversions.push(`${r.sel} 悬停变暗（${rest.varRef || rest.bgVal} -> ${r.varRef || r.bgVal}）`);
        }
      }

      // 11b) 托盘/表头容器用 --surface-soft，内部激活态控件回退更暗 --surface 或悬停变暗
      const trayContainers = bgRules.filter(
        (r) =>
          r.varRef === '--surface-soft' &&
          /(?:group|switch|tabs?|tray|segmented|track|bar|thead\s+th)$/i.test(r.sel.replace(/^\./, '').split(/\s+/).at(-1) || ''),
      );
      const activeControls = bgRules.filter(
        (r) =>
          /(?:\[aria-pressed=["']?true["']?\]|\[aria-selected=["']?true["']?\]|\.is-active\b|\.active\b)/i.test(r.sel) &&
          r.lum < lumSoft - 0.002,
      );

      for (const tray of trayContainers) {
        const trayClass = tray.sel.match(/\.([a-zA-Z0-9_-]+)/)?.[1];
        for (const act of activeControls) {
          const actClass = act.sel.match(/\.([a-zA-Z0-9_-]+)/)?.[1];
          if (!trayClass || !actClass) continue;
          const prefixMatch = trayClass.split('-')[0] && actClass.startsWith(trayClass.split('-')[0]);
          const domMatch =
            isHtml &&
            new RegExp(`class=["'][^"']*\\b${escapeRegExp(trayClass)}\\b[^"']*["'][\\s\\S]{0,600}class=["'][^"']*\\b${escapeRegExp(actClass)}\\b`, 'i').test(html);
          if (domMatch || prefixMatch) {
            darkInversions.push(`容器 ${tray.sel}(--surface-soft) 内激活态 ${act.sel}(${act.varRef || act.bgVal}) 亮度倒挂`);
          }
        }
      }

      // 11c) thead th 为 --surface-soft 时，表头按钮 :hover 跌入更暗底色
      const theadThSoft = bgRules.some((r) => /thead\s+th$/i.test(r.sel) && r.varRef === '--surface-soft');
      if (theadThSoft) {
        for (const r of bgRules) {
          if (/:hover\b/i.test(r.sel) && /(?:sort-btn|th\s+button)/i.test(r.sel) && r.lum < lumSoft - 0.0002) {
            darkHoverWarnings.push(`${r.sel} 悬停底 ${r.varRef || r.bgVal} 暗于表头 --surface-soft`);
          }
        }
      }
    }

    const uniqInversions = [...new Set(darkInversions)];
    if (uniqInversions.length > 0) {
      fails.push(`深色模式表面明暗倒挂（${uniqInversions.length} 处）：${uniqInversions.slice(0, 4).join('；')}。请增设比 --surface 更暗的凹槽变量 --well-bg（凹槽底 < 静息态 ≤ 悬停态 < 激活态）。`);
    } else {
      passes.push('深色模式表面明暗层级单调递增（无倒挂）');
    }
    if (darkHoverWarnings.length > 0) {
      warns.push(`深色表头/按钮悬停变暗（${darkHoverWarnings.slice(0, 3).join('；')}），建议悬停提亮至更高层级表面。`);
    }
  }

  // 12. 行内文本 white-space: nowrap 溢出与盒模型切换检查
  const inlineNowrapHits = [];
  const inlineBoxSwitchHits = [];
  const INLINE_TOKEN_END_RE = /(?:^|[\s>+~])(?:code|strong|em|mark|\.(?:inline-code|tech-token|cloze-target|key-conclusion))$/i;
  const STATE_CLOZE_RE = /(?:\.is-masked\b|\.is-cloze\b|\.cloze-target\.)/i;

  const pseudoOverlaySels = new Set();
  for (const blk of blocks) {
    const sel = stripCssComments(blk.selector).trim();
    const declMap = getDeclMap(blk);
    if (/::(?:after|before)\b/i.test(sel) && declMap.get('position')?.val === 'absolute') {
      const contentVal = declMap.get('content')?.val || '';
      if (contentVal && !/^["']{2}$|^none$/i.test(contentVal)) {
        for (const s of splitSelectorList(sel)) {
          pseudoOverlaySels.add(s.replace(/::(?:after|before)\b/gi, '').trim());
        }
      }
    }
  }

  for (const blk of blocks) {
    const sel = stripCssComments(blk.selector).trim();
    if (!sel || /^@|^(?:from|to|\d+%)/i.test(sel)) continue;
    const declMap = getDeclMap(blk);
    const wsDecl = declMap.get('white-space');
    if (wsDecl && !wsDecl.hasFixed && /^nowrap(?:\s*!important)?$/i.test(wsDecl.val)) {
      for (const s of splitSelectorList(sel)) {
        if (INLINE_TOKEN_END_RE.test(s.trim())) {
          inlineNowrapHits.push(s.trim());
        }
      }
    }

    const dispDecl = declMap.get('display');
    for (const s of splitSelectorList(sel)) {
      const st = s.trim();
      if (!STATE_CLOZE_RE.test(st) || /::(?:before|after)\b/i.test(st)) continue;
      if (dispDecl && !dispDecl.hasFixed && /^inline-block(?:\s*!important)?$/i.test(dispDecl.val)) {
        inlineBoxSwitchHits.push(`${st} (display: inline-block)`);
      } else if (pseudoOverlaySels.has(st)) {
        inlineBoxSwitchHits.push(`${st} (::after 覆盖文本)`);
      }
    }
  }

  if (inlineNowrapHits.length > 0) {
    fails.push(`行内文本滥用 white-space: nowrap（${[...new Set(inlineNowrapHits)].slice(0, 4).join('；')}）：窄屏下长命令/长词会被裁切，请保持可断行并按需使用 overflow-wrap: anywhere（确需禁换行加 /* @inline-nowrap */）。`);
  } else {
    passes.push('正文行内代码/强调词未滥用 white-space: nowrap');
  }
  if (inlineBoxSwitchHits.length > 0) {
    fails.push(`行内状态类切换盒模型或叠字（${[...new Set(inlineBoxSwitchHits)].slice(0, 3).join('；')}）：inline ↔ inline-block 或绝对定位 ::after 易引发重排与长句裁切。`);
  } else {
    passes.push('行内状态类无盒模型跳变/叠字裁切隐患');
  }

  // 13. 响应式结构完整性（Grid 槽位闭合 / @container 配对 / SVG 窄屏字号 / 小屏热区 & 裸 checkbox）
  // 13a) Grid 槽位闭合
  const gridSlotFails = [];
  for (const blk of blocks) {
    const declMap = getDeclMap(blk);
    const gta = declMap.get('grid-template-areas');
    if (!gta || /^none$/i.test(gta.val)) continue;
    const areaNames = new Set();
    for (const qm of gta.val.matchAll(/["']([^"']+)["']/g)) {
      for (const tok of qm[1].trim().split(/\s+/)) {
        if (tok && tok !== '.' && tok !== 'none') areaNames.add(tok);
      }
    }
    if (areaNames.size === 0) continue;
    const ctxKey = blk.context.join('||');
    const boundNames = new Set();
    for (const other of blocks) {
      const otherCtxKey = other.context.join('||');
      if (otherCtxKey !== ctxKey && other.context.length > 0) continue;
      const oMap = getDeclMap(other);
      const ga = oMap.get('grid-area');
      if (ga) {
        const firstTok = ga.val.split('/')[0].trim();
        if (firstTok) boundNames.add(firstTok);
      }
    }
    const unbound = [...areaNames].filter((n) => !boundNames.has(n));
    if (unbound.length > 0) {
      gridSlotFails.push(`${stripCssComments(blk.selector).trim()} 存在未绑定槽位：${unbound.join(', ')}`);
    }
  }
  if (gridSlotFails.length > 0) {
    fails.push(`Grid 槽位未闭合（${gridSlotFails.slice(0, 3).join('；')}）：grid-template-areas 中命名区域缺少对应 grid-area 绑定。`);
  } else {
    passes.push('Grid 命名槽位全部闭合');
  }

  // 13b) @container 隐藏 thead 与 @media 排序栏断点配对
  const containerTheadMax = [];
  const mediaSortBarMax = [];
  for (const blk of blocks) {
    const sel = stripCssComments(blk.selector).trim();
    const declMap = getDeclMap(blk);
    const cMax = extractContainerMaxWidth(blk.context);
    if (cMax !== null && /\bthead\b/i.test(sel) && /^none(?:\s*!important)?$/i.test(declMap.get('display')?.val || '')) {
      containerTheadMax.push(cMax);
    }
    const mMax = extractMaxWidthFromContext(blk.context);
    if (mMax !== null && /sort-bar/i.test(sel) && /^(?:flex|grid|block)/i.test(declMap.get('display')?.val || '')) {
      mediaSortBarMax.push(mMax);
    }
  }
  if (containerTheadMax.length > 0 && mediaSortBarMax.length > 0) {
    warns.push(`检测到表格表头在 @container (${Math.max(...containerTheadMax)}px) 内隐藏，而替代排序栏仅在 @media (${Math.max(...mediaSortBarMax)}px) 内显现：含侧栏的桌面中间视口可能出现排序控件真空，建议统一用 @container 或同步计算断点。`);
  }

  // 13c) 宽幅 SVG 窄屏字号可读性（375px 视口等效字号 >= 9.5px）
  if (isHtml) {
    const svgSmallFontFails = [];
    for (const m of html.matchAll(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi)) {
      const attrs = m[1];
      const inner = m[2];
      const vbMatch = attrs.match(/viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
      if (!vbMatch) continue;
      const vbW = Number.parseFloat(vbMatch[1]);
      if (vbW < 500) continue;
      const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
      const classMatch = attrs.match(/\bclass=["']([^"']+)["']/i);
      const classes = classMatch ? classMatch[1].trim().split(/\s+/) : [];
      // 在自身内联或 JS 注入文本中收集字号
      let textSources = inner;
      if (idMatch && js) {
        const idRe = new RegExp(`(?:getElementById\\(['"]${escapeRegExp(idMatch[1])}['"]\\)|${escapeRegExp(idMatch[1])})[\\s\\S]{0,1200}innerHTML\\s*=`, 'i');
        if (idRe.test(js)) textSources += '\n' + js;
      }
      if (!/<text\b/i.test(textSources)) continue;
      const fontSizes = [...textSources.matchAll(/<text\b[^>]*font-size=["']?([\d.]+)(?:px)?["']?/gi)].map((fm) => Number.parseFloat(fm[1]));
      const minFont = fontSizes.length > 0 ? Math.min(...fontSizes) : 12;

      // 检查 CSS 是否 width: 100% 且无足够 min-width 保护
      let scalesFullWidth = false;
      let hasMinWidthProtection = false;
      const selMatchRe = new RegExp(`(?:^|[\\s,])(?:svg${idMatch ? `|#${escapeRegExp(idMatch[1])}` : ''}${classes.map((c) => `|\\.${escapeRegExp(c)}`).join('')})(?:$|[\\s,])`, 'i');
      for (const blk of blocks) {
        if (!selMatchRe.test(stripCssComments(blk.selector))) continue;
        const dm = getDeclMap(blk);
        if (/^100%$/i.test(dm.get('width')?.val || '')) scalesFullWidth = true;
        const mw = parseLengthPx(dm.get('min-width')?.val || dm.get('min-inline-size')?.val);
        if (mw !== null && (minFont * mw) / vbW >= 9.5) hasMinWidthProtection = true;
        const explicitW = parseLengthPx(dm.get('width')?.val);
        if (explicitW !== null && (minFont * explicitW) / vbW >= 9.5) hasMinWidthProtection = true;
      }
      if (scalesFullWidth && !hasMinWidthProtection) {
        const equiv = (minFont * 343) / vbW;
        if (equiv < 9.5) {
          svgSmallFontFails.push(`${idMatch ? `#${idMatch[1]}` : 'svg'} (viewBox 宽 ${vbW}, 最小字号 ${minFont}px → 375px 下等效 ${equiv.toFixed(1)}px)`);
        }
      }
    }
    if (svgSmallFontFails.length > 0) {
      fails.push(`宽幅 SVG 窄屏字号过小（${svgSmallFontFails.join('；')}）：请设置 min-width 配合横向滚动容器，或为窄屏重绘 SVG，确保等效字号 >= 9.5px。`);
    } else {
      passes.push('宽幅 SVG 窄屏等效字号可读');
    }
  }

  // 13d) 移动端触控热区 & 桌面端裸 checkbox
  const INTERACTIVE_UI_RE = /(?:^|[\s,])(?:\.(?:[\w-]*btn[\w-]*|filter-chip|matrix-cell|mobile-sort-chip|view-tab|code-tab|nav-link|toc-dialog-link)|summary|button)(?:$|[\s,:.[])/i;
  const mobileTouchFails = [];
  const mobileTouchWarns = [];
  const mobileOverridden = new Set();

  for (const blk of blocks) {
    const mMax = extractMaxWidthFromContext(blk.context);
    if (mMax === null || mMax > 860) continue;
    const sel = stripCssComments(blk.selector).trim();
    const dm = getDeclMap(blk);
    const mh = parseLengthPx(dm.get('min-height')?.val || dm.get('height')?.val);
    if (mh === null) continue;
    for (const s of splitSelectorList(sel)) {
      if (/::(?:before|after)\b/i.test(s)) continue;
      if (!INTERACTIVE_UI_RE.test(s)) continue;
      mobileOverridden.add(s.trim().split(/[\s:[]/)[0]);
      if (mh < 36) mobileTouchFails.push(`${s.trim()} (${mh}px)`);
      else if (mh < 44 && mMax <= 640) mobileTouchWarns.push(`${s.trim()} (${mh}px)`);
    }
  }
  for (const blk of blocks) {
    if (blk.context.some((c) => /@media/i.test(c))) continue;
    const sel = stripCssComments(blk.selector).trim();
    const dm = getDeclMap(blk);
    const mh = parseLengthPx(dm.get('min-height')?.val || dm.get('height')?.val);
    if (mh === null || mh >= 36) continue;
    for (const s of splitSelectorList(sel)) {
      if (/::(?:before|after)\b/i.test(s)) continue;
      if (!INTERACTIVE_UI_RE.test(s)) continue;
      const baseClass = s.trim().split(/[\s:[]/)[0];
      if (!mobileOverridden.has(baseClass) && baseClass.startsWith('.')) {
        mobileTouchWarns.push(`${baseClass} 基础高度 ${mh}px 且小屏未放大至 >= 36px`);
      }
    }
  }
  if (mobileTouchFails.length > 0) {
    fails.push(`移动端触控热区不足 36px（${[...new Set(mobileTouchFails)].slice(0, 4).join('；')}）。`);
  } else {
    passes.push('移动端显式触控热区无低于 36px 硬伤');
  }
  if (mobileTouchWarns.length > 0) {
    warns.push(`小屏触控热区偏紧凑或未随断点放大（${[...new Set(mobileTouchWarns)].slice(0, 4).join('；')}），移动端建议 >= 44px。`);
  }

  // 裸 checkbox 检查（未包裹在 <label> 内且小于 24px）
  if (isHtml) {
    const combinedMarkup = `${html}\n${js}`;
    const cbMatches = [...combinedMarkup.matchAll(/<input\b[^>]*type=["']checkbox["'][^>]*>/gi)];
    const bareCbWarns = [];
    for (const cm of cbMatches) {
      const idx = cm.index ?? 0;
      const before = combinedMarkup.slice(Math.max(0, idx - 400), idx);
      const lastOpenLabel = before.lastIndexOf('<label');
      const lastCloseLabel = before.lastIndexOf('</label');
      const insideLabel = lastOpenLabel !== -1 && lastOpenLabel > lastCloseLabel;
      if (insideLabel) continue;
      const clsMatch = cm[0].match(/class=["']([^"']+)["']/i);
      const cls = clsMatch ? clsMatch[1].trim().split(/\s+/)[0] : '';
      let sizePx = 16;
      if (cls) {
        for (const blk of blocks) {
          const cleanSel = stripCssComments(blk.selector);
          if (/::(?:before|after)\b/i.test(cleanSel)) continue;
          if (new RegExp(`\\.${escapeRegExp(cls)}\\b`).test(cleanSel) && !blk.context.some((c) => /@media/i.test(c))) {
            const dm = getDeclMap(blk);
            const w = parseLengthPx(dm.get('width')?.val);
            if (w !== null) sizePx = w;
          }
        }
      }
      if (sizePx < 24) {
        bareCbWarns.push(cls ? `.${cls} (${sizePx}px)` : `checkbox (${sizePx}px)`);
      }
    }
    if (bareCbWarns.length > 0) {
      warns.push(`检测到 ${bareCbWarns.length} 处桌面端裸 checkbox（${[...new Set(bareCbWarns)].slice(0, 3).join('；')}）未包裹在 <label> 内且尺寸 < 24px，建议外包 label 扩大可点热区。`);
    }
  }

  // 14. 渐进增强与状态同步自检
  // 14a) animation-timeline: scroll() 位于 prefers-reduced-motion: no-preference 内但 JS 未同时判断减动效
  const scrollTimelineInReducedMotion = blocks.some(
    (blk) =>
      blk.context.some((c) => /prefers-reduced-motion\s*:\s*no-preference/i.test(c)) &&
      /animation-timeline\s*:\s*scroll/i.test(blk.decls.join(';')),
  );
  if (scrollTimelineInReducedMotion && js) {
    const jsChecksTimeline = /CSS\.supports\([^)]*animation-timeline/i.test(js);
    const jsChecksReduced = /prefers-reduced-motion/i.test(js);
    if (jsChecksTimeline && !jsChecksReduced) {
      fails.push('animation-timeline: scroll() 被包裹在 prefers-reduced-motion: no-preference 中，但 JS 回退分支仅判 CSS.supports() 未判减动效，系统开启减弱动效时进度条将锁死在 0%。');
    } else if (jsChecksTimeline) {
      passes.push('animation-timeline: scroll() 回退逻辑已同步考虑 prefers-reduced-motion');
    }
  }

  // 14b) aria-current="true" 与 :target-current / .target-current 同步检查
  if (isHtml && /aria-current\s*=\s*["']true["']|setAttribute\(['"]aria-current['"]/i.test(`${html}\n${js}`)) {
    const missingAriaCurrent = [];
    for (const blk of blocks) {
      const sel = stripCssComments(blk.selector).trim();
      if (!/(?::target-current|\.target-current\b)/i.test(sel)) continue;
      for (const s of splitSelectorList(sel)) {
        const base = s.replace(/:is\([^)]*\)|:target-current|\.target-current/gi, '').trim();
        if (!base) continue;
        const hasAriaRule = blocks.some((other) => {
          const os = stripCssComments(other.selector);
          return os.includes(base) && /\[aria-current(?:=["']?true["']?)?\]/i.test(os);
        });
        if (!hasAriaRule) missingAriaCurrent.push(base);
      }
    }
    if (missingAriaCurrent.length > 0) {
      fails.push(`目录/导航仅用 :target-current / .target-current 高亮，缺少 [aria-current="true"] 兜底样式（${[...new Set(missingAriaCurrent)].join('；')}），可能导致首屏或旧浏览器无激活态。`);
    } else {
      passes.push('aria-current="true" 激活态样式同步完整');
    }
  }

  // ==================== 新增门禁（交互零位移 & 受控输入防抢焦点） ====================

  // 15. 交互表格缺失 table-layout: fixed 检查
  const INTERACTIVE_TABLE_MARKUP_RE =
    /<input\b[^>]*type=["']?(?:checkbox|radio|number|range|text|search)["']?|<button\b|<select\b|role=["']switch["']|class=["'][^"']*(?:badge|status|pill|tag|switch|toggle|shadow-tag)/i;
  const interactiveTableFails = [];
  const interactiveTableColWarns = [];
  let checkedInteractiveTables = 0;

  const hasFixedTableLayoutFor = (tokens) => {
    const selRe = new RegExp(
      `(?:^|[\\s,>+~])(?:table${tokens.map((t) => `|${escapeRegExp(t)}`).join('')})(?:$|[\\s,:.[>+~])`,
      'i',
    );
    let hasFixed = false;
    let hasColWidth = false;
    for (const blk of blocks) {
      const cleanSel = stripCssComments(blk.selector).trim();
      if (!cleanSel || /^@/.test(cleanSel)) continue;
      if (blk.context.some((c) => /@media\s*\(\s*max-width/i.test(c))) continue;
      const dm = getDeclMap(blk);
      if (selRe.test(cleanSel)) {
        if (dm.get('table-layout')?.hasFixed || /\/\*\s*@table-auto\s*\*\//i.test(blk.selector)) {
          return { hasFixed: true, hasColWidth: true };
        }
        if (/^fixed(?:\s*!important)?$/i.test(dm.get('table-layout')?.val || '')) {
          hasFixed = true;
        }
      }
      if (
        (selRe.test(cleanSel) || /\b(?:th|td|col)\b/i.test(cleanSel)) &&
        /\b(?:th|col|colgroup)\b/i.test(cleanSel) &&
        (dm.has('width') || dm.has('inline-size'))
      ) {
        hasColWidth = true;
      }
    }
    return { hasFixed, hasColWidth };
  };

  if (isHtml) {
    const tableBlocks = [...html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)];
    for (const tm of tableBlocks) {
      const attrs = tm[1];
      const inner = tm[2];
      let isInteractive = INTERACTIVE_TABLE_MARKUP_RE.test(inner);
      if (!isInteractive && js) {
        const tbodyIds = [...inner.matchAll(/<tbody\b[^>]*\bid=["']([^"']+)["']/gi)].map((m) => m[1]);
        for (const tid of tbodyIds) {
          if (new RegExp(`\\b${escapeRegExp(tid)}\\b`).test(js) && INTERACTIVE_TABLE_MARKUP_RE.test(js)) {
            isInteractive = true;
            break;
          }
        }
      }
      if (!isInteractive) continue;

      checkedInteractiveTables += 1;
      const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
      const clsMatch = attrs.match(/\bclass=["']([^"']+)["']/i);
      const tokens = [];
      if (idMatch) tokens.push(`#${idMatch[1]}`);
      if (clsMatch) {
        for (const c of clsMatch[1].trim().split(/\s+/)) {
          if (c) tokens.push(`.${c}`);
        }
      }
      const label = tokens[0] || '<table>';
      const { hasFixed, hasColWidth } = hasFixedTableLayoutFor(tokens);
      if (!hasFixed) {
        interactiveTableFails.push(label);
      } else if (!/<colgroup\b/i.test(inner) && !hasColWidth && !/<th\b[^>]*style=["'][^"']*width/i.test(inner)) {
        interactiveTableColWarns.push(label);
      }
    }
  } else {
    // 纯 CSS 兜底：若存在带 border-collapse 的 table 规则且同文件含开关/动态状态徽章
    const hasInteractiveTableCss = blocks.some((b) =>
      /\.(?:switch|toggle|status-badge|badge-|shadow-tag)/i.test(stripCssComments(b.selector)),
    );
    if (hasInteractiveTableCss) {
      for (const blk of blocks) {
        const sel = stripCssComments(blk.selector).trim();
        if (!sel || /^@/.test(sel)) continue;
        if (!/(?:^|[\s,])(?:table|\.[a-z0-9_-]*table)(?:$|[\s,:.[])/i.test(sel)) continue;
        const dm = getDeclMap(blk);
        if (!dm.has('border-collapse')) continue;
        checkedInteractiveTables += 1;
        const tokens = splitSelectorList(sel).filter((s) => s.startsWith('.') || s.startsWith('#'));
        const { hasFixed } = hasFixedTableLayoutFor(tokens);
        if (!hasFixed) interactiveTableFails.push(sel);
      }
    }
  }

  if (interactiveTableFails.length > 0) {
    fails.push(`交互表格缺失 table-layout: fixed（${[...new Set(interactiveTableFails)].slice(0, 4).join('；')}）：含开关、按钮或动态徽章的表格必须声明 table-layout: fixed 并配合 <colgroup> 或显式列宽防抖动（确需自适应可加 /* @table-auto */）。`);
  } else if (checkedInteractiveTables > 0) {
    passes.push(`交互表格已声明 table-layout: fixed 锁定列宽（共检查 ${checkedInteractiveTables} 个）`);
  }
  if (interactiveTableColWarns.length > 0) {
    warns.push(`交互表格已声明 table-layout: fixed 但未检测到 <colgroup> 或显式列宽（${[...new Set(interactiveTableColWarns)].slice(0, 3).join('；')}），建议补充显式列宽并为状态徽章设定稳定 min-width。`);
  }

  // 16. 主面板切页动画滥用 translateY 检查
  const NON_ZERO_TY_RE =
    /translateY\(\s*(?!0(?:\.0+)?(?:px|rem|em|%)?\s*\))[^)]+\)|translate3d\(\s*[^,]+,\s*(?!0(?:\.0+)?(?:px|rem|em|%)?\s*,)[^,]+,|translate\(\s*[^,]+,\s*(?!0(?:\.0+)?(?:px|rem|em|%)?\s*\))[^)]+\)/i;
  const verticalTranslateKeyframes = new Set();

  for (const blk of blocks) {
    const kfCtx = blk.context.find((c) => /^@(?:-\w+-)?keyframes\s+([\w-]+)/i.test(stripCssComments(c).trim()));
    if (!kfCtx) continue;
    if (/\/\*\s*@reading-transition\s*\*\//i.test(kfCtx)) continue;
    const kfName = stripCssComments(kfCtx).trim().match(/^@(?:-\w+-)?keyframes\s+([\w-]+)/i)?.[1];
    if (!kfName) continue;
    for (const rawDecl of blk.decls) {
      if (/\/\*\s*@reading-transition\s*\*\//i.test(rawDecl)) continue;
      const decl = stripCssComments(rawDecl).trim();
      const ci = decl.indexOf(':');
      if (ci <= 0) continue;
      const prop = decl.slice(0, ci).trim().toLowerCase();
      const val = decl.slice(ci + 1).trim();
      if (
        (prop === 'transform' && NON_ZERO_TY_RE.test(val)) ||
        (prop === 'translate' && /^\S+\s+(?!0(?:\.0+)?(?:px|rem|em|%)?(?:\s|$))\S+/i.test(val))
      ) {
        verticalTranslateKeyframes.add(kfName);
      }
    }
  }

  const tabpanelTokens = new Set();
  if (isHtml) {
    for (const m of html.matchAll(/<[a-z0-9-]+\b([^>]*\brole=["']tabpanel["'][^>]*)>/gi)) {
      const attrs = m[1];
      const idM = attrs.match(/\bid=["']([^"']+)["']/i);
      if (idM) tabpanelTokens.add(`#${idM[1]}`);
      const clsM = attrs.match(/\bclass=["']([^"']+)["']/i);
      if (clsM) {
        for (const c of clsM[1].trim().split(/\s+/)) {
          if (c) tabpanelTokens.add(`.${c}`);
        }
      }
    }
  }

  const PANEL_SWITCH_SEL_RE =
    /\[role=["']?tabpanel["']?\]|\.(?:[\w-]*view-panel[\w-]*|[\w-]*tab-panel[\w-]*|[\w-]*tabpanel[\w-]*|[\w-]*panel-enter[\w-]*|[\w-]*pane-enter[\w-]*|[\w-]*view-enter[\w-]*|[\w-]*console-panel[\w-]*|[\w-]*dashboard-panel[\w-]*|[\w-]*sandbox-panel[\w-]*)/i;
  const panelTranslateYHits = [];
  let hasPanelContainer = tabpanelTokens.size > 0;

  for (const blk of blocks) {
    if (blk.context.some((c) => /@keyframes/i.test(c))) continue;
    const rawSel = blk.selector;
    const sel = stripCssComments(rawSel).trim();
    if (!sel || /^@/.test(sel)) continue;
    if (/\/\*\s*@reading-transition\s*\*\//i.test(rawSel)) continue;

    const isPanelSel =
      PANEL_SWITCH_SEL_RE.test(sel) ||
      [...tabpanelTokens].some((tok) => new RegExp(`(?:^|[\\s,>+~])${escapeRegExp(tok)}(?:$|[\\s,:.[>+~])`).test(sel));
    if (!isPanelSel) continue;
    hasPanelContainer = true;

    const dm = getDeclMap(blk);
    const animDecl = dm.get('animation') || dm.get('animation-name');
    if (animDecl && !animDecl.hasFixed) {
      for (const kf of verticalTranslateKeyframes) {
        if (new RegExp(`\\b${escapeRegExp(kf)}\\b`).test(animDecl.val)) {
          panelTranslateYHits.push(`${sel} (animation: ${kf})`);
        }
      }
    }
    const transDecl = dm.get('transform');
    if (transDecl && !transDecl.hasFixed && NON_ZERO_TY_RE.test(transDecl.val)) {
      panelTranslateYHits.push(`${sel} (transform: ${transDecl.val})`);
    }
    const indTrans = dm.get('translate');
    if (indTrans && !indTrans.hasFixed && /^\S+\s+(?!0(?:\.0+)?(?:px|rem|em|%)?(?:\s|$))\S+/i.test(indTrans.val)) {
      panelTranslateYHits.push(`${sel} (translate: ${indTrans.val})`);
    }
  }

  if (panelTranslateYHits.length > 0) {
    fails.push(`主面板切页动画滥用 translateY 位移（${[...new Set(panelTranslateYHits)].slice(0, 4).join('；')}）：高频工具台/控制台 Tab 切页严禁对整块主区域容器使用 translateY，请改为纯 opacity 过渡或即时切换（仅单篇精读/翻页视图可加 /* @reading-transition */）。`);
  } else if (hasPanelContainer) {
    passes.push('主面板 Tab/视图切换无 translateY 纵向位移抖动');
  }

  // 17. input 事件内反向覆写输入框 value 做 Math.max clamp（防抢输入）
  if (isHtml && js) {
    const inputHandlers = extractInputEventHandlers(js);
    const clampHijacks = [];
    const CONTAINER_RECEIVER_RE = /^(?:document|window|body|form|panel|inspector|sidebar|main|container|root|app|shell|wrapper)/i;

    for (const h of inputHandlers) {
      if (/@clamp-on-input-ok/i.test(h.body)) continue;
      if (!/Math\.(?:max|clamp)\s*\(/.test(h.body)) continue;

      const evName = h.eventParam ? escapeRegExp(h.eventParam) : '(?:e|evt|event)';
      const targetExpr = `(?:${evName}\\s*\\.\\s*(?:target|currentTarget)|this)`;

      // 收集通过 Math.max / Math.clamp 计算出的局部变量名
      const clampedVars = [];
      for (const vm of h.body.matchAll(/(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*[^;\n{}]*Math\.(?:max|clamp)\s*\(/g)) {
        if (vm[1] && !/^(?:return|if|else)$/.test(vm[1])) clampedVars.push(vm[1]);
      }

      const directTargetWrite = new RegExp(`${targetExpr}\\s*\\.\\s*value\\s*=\\s*[^;\\n}]*Math\\.(?:max|clamp)\\s*\\(`).test(h.body);
      const varTargetWrite =
        clampedVars.length > 0 &&
        new RegExp(`${targetExpr}\\s*\\.\\s*value\\s*=\\s*(?:String\\s*\\(\\s*)?(?:${clampedVars.map(escapeRegExp).join('|')})\\b`).test(h.body);

      let sameReceiverWrite = false;
      if (h.receiver && !/range|slider/i.test(h.receiver) && !CONTAINER_RECEIVER_RE.test(h.receiver)) {
        const recEsc = escapeRegExp(h.receiver);
        const directRec = new RegExp(`\\b${recEsc}\\s*\\.\\s*value\\s*=\\s*[^;\\n}]*Math\\.(?:max|clamp)\\s*\\(`).test(h.body);
        const varRec =
          clampedVars.length > 0 &&
          new RegExp(`\\b${recEsc}\\s*\\.\\s*value\\s*=\\s*(?:String\\s*\\(\\s*)?(?:${clampedVars.map(escapeRegExp).join('|')})\\b`).test(h.body);
        sameReceiverWrite = directRec || varRec;
      }

      if (directTargetWrite || varTargetWrite || sameReceiverWrite) {
        clampHijacks.push(h.receiver ? `${h.receiver} input 监听` : 'input 事件监听');
      }
    }

    if (clampHijacks.length > 0) {
      fails.push(`检测到 ${clampHijacks.length} 处 input 事件内使用 Math.max 反向覆写当前输入框 value（${[...new Set(clampHijacks)].slice(0, 3).join('；')}），会导致输入多位数字时首字被强制改写；请仅在 change / blur 时做范围 Clamp（特殊场景可加 /* @clamp-on-input-ok */）。`);
    } else if (inputHandlers.length > 0) {
      passes.push('input 事件无 Math.max 反向覆写抢输入隐患');
    }
  }

  // 18. 提醒：主工作区上方通过 hidden 切换警示/冲突横幅导致文档流下推
  if (isHtml) {
    const htmlOutsideDialog = html.replace(/<dialog\b[\s\S]*?<\/dialog>/gi, '');
    const hiddenBanners = [
      ...htmlOutsideDialog.matchAll(
        /<(?:div|aside|section|p)\b[^>]*(?:id|class)=["'][^"']*(?:shadow-alert|alert-banner|warning-banner|conflict-banner|notice-banner|status-banner)[^"']*["'][^>]*\bhidden\b[^>]*>/gi,
      ),
    ];
    if (hiddenBanners.length > 0) {
      warns.push(`检测到 ${hiddenBanners.length} 处使用 hidden 显隐切换的警示/状态横幅：主内容上方动态插拔文档流横幅会把整页往下推，建议改为常驻固定高度状态槽（无异常时展示正常文案）或悬浮/角标。`);
    }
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
