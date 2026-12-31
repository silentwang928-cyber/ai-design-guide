#!/usr/bin/env node
/**
 * lint-ui.mjs — 团队自主 UI 工程硬底线静态体检脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node scripts/lint-ui.mjs <file.html|file.css> [--strict-no-overshoot]
 *
 * 自动检查 16 大类可机器验收的工程与审美底线：
 *   1. 字号 Token 与最小可读字号纪律：禁止裸写半像素字号、禁止散写裸字号、禁止内联 font-size、拦截核心正文/按钮/输入/表格大面积使用 < 12px
 *   2. 禁止 transition: all
 *   3. 禁止双层透明文字叠影残影模式（.ghost-layer）
 *   4. 中文标题字体栈避开 Windows SimSun 假粗体
 *   5. 无障碍与减动效底线：保留 :focus-visible、禁用全局 0.01ms 粗暴禁动效、检查 prefers-reduced-motion、检查 tablist 语义
 *   6. 滚动稳位（scrollbar-gutter / overscroll-behavior）与禁用 Emoji 当 UI 图标
 *   7. 暗色模式防穿帮：存在暗色主题时，拦截组件/弹窗内裸写 white / #fff / #000 背景绕过主题变量
 *   8. Token 语义角色隔离：拦截将 *-ink 前景色变量直接用作 background/background-color
 *   9. 深色表面明暗倒挂：检测 --surface-soft 亮于 --surface 时激活态/悬停态反而变暗的反直觉分层
 *  10. 行内排版守恒：拦截行内代码/强调词无条件 white-space: nowrap 及遮盖态切换 inline-block 叠字
 *  11. 响应式结构完整性：Grid 槽位闭合、@container/@media 排序栏配对、SVG 窄屏等效字号（含 JS 动态注入）、小屏热区（含 range/number）、裸 checkbox 与手机端误藏纯图标按钮 SVG
 *  12. 渐进增强与状态同步：animation-timeline 减动效 JS 漏判、:target-current 缺少 [aria-current="true"]
 *  13. 交互零位移、受控输入与原地更新：交互表格缺失 table-layout: fixed、主面板切页动画滥用 translateY、input 事件内 Math.max 覆写输入框值、input 未判空直接 Number("") 误触发 0、带 CSS transition 的 SVG/高频 HTML 控件被 innerHTML 销毁重建、高频控件焦点保持与全站点击控件手感一致提醒
 *  14. 审美坏味道轻量体检（[WARN]）：过度滥用 font-weight: 700、无意义 24px 点阵背景套壳、列表内带边框胶囊贴纸轰炸（单条预算 <= 1）与简笔画四方框 SVG 流程图
 *  15. 运行期 JS 零报错静态底线：内联脚本语法编译校验（node:vm）与未声明自由标识符静态拦截（防缺漏变量声明导致首屏白板）
 *  16. DOM ID 唯一性底线：拦截静态 HTML 重复 id 及 JS 用 innerHTML / cloneNode(true) 整块复制含 id 容器（如桌面侧栏克隆进移动抽屉）的反模式
 *
 * 任一 [FAIL] 硬失败时退出码为 1；[WARN] 提醒不阻塞但须人工复核。
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { themeVars, resolveColor, luminance, composite } from './contrast.mjs';

function extractParts(source, filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.css')) return { isHtml: false, css: source, html: '', js: '', scripts: [] };
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm') || /<html\b|<style\b[^>]*>[\s\S]*?<\/style>/i.test(source);
  if (!isHtml) return { isHtml: false, css: source, html: '', js: '', scripts: [] };
  const cssParts = [];
  for (const m of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) cssParts.push(m[1]);
  const scripts = [];
  for (const m of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeM = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
    const typeVal = typeM ? typeM[1].trim().toLowerCase() : '';
    if (typeVal && !/^(?:text\/javascript|application\/javascript|module)$/.test(typeVal)) continue;
    if (body.trim()) scripts.push({ code: body, isModule: typeVal === 'module' });
  }
  const htmlOnly = source
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return { isHtml: true, css: cssParts.join('\n'), html: htmlOnly, js: scripts.map((s) => s.code).join('\n'), scripts };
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

const JS_OPT_OUT_RE = /@(?:clamp-on-input-ok|empty-number-ok|svg-rebuild-ok|focus-preserve-ok|pill-budget-ok|svg-box-ok|dom-rebuild-ok|globals|dup-id-ok)/i;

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
      out += JS_OPT_OUT_RE.test(comment) ? comment : ' ';
      i = end - 1;
      continue;
    }
    if (ch === '/' && js[i + 1] === '*') {
      const close = js.indexOf('*/', i + 2);
      const end = close === -1 ? js.length : close + 2;
      const comment = js.slice(i, end);
      out += JS_OPT_OUT_RE.test(comment) ? comment : ' ';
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
    /(?:((?:[A-Za-z_$][\w$]*\s*\.\s*)*[A-Za-z_$][\w$]*)\s*\.\s*)?addEventListener\s*\(\s*['"]input['"]\s*,\s*/g,
    /((?:[A-Za-z_$][\w$]*\s*\.\s*)*[A-Za-z_$][\w$]*)\s*\.\s*oninput\s*=\s*/g,
  ];

  for (const re of bindingPatterns) {
    for (const m of js.matchAll(re)) {
      const receiver = (m[1] || '').replace(/\s*\.\s*/g, '.');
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

function extractJsFunctionBodies(rawJs) {
  const js = stripJsCommentsKeepAnnotations(rawJs);
  const out = [];
  const seen = new Set();

  const patterns = [
    { re: /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g, nameIdx: 1 },
    {
      re: /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\s*\([^)]*\)|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)\s*\{/g,
      nameIdx: 1,
    },
    {
      re: /addEventListener\s*\(\s*['"]([a-zA-Z]+)['"]\s*,\s*(?:async\s+)?(?:function(?:\s+[A-Za-z_$][\w$]*)?\s*\([^)]*\)|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)\s*\{/g,
      nameIdx: 1,
      prefix: 'on:',
    },
  ];

  for (const { re, nameIdx, prefix } of patterns) {
    for (const m of js.matchAll(re)) {
      const braceIdx = (m.index ?? 0) + m[0].length - 1;
      if (seen.has(braceIdx)) continue;
      seen.add(braceIdx);
      const sliced = extractBalancedSlice(js, braceIdx, '{', '}');
      if (sliced) {
        out.push({ name: `${prefix || ''}${m[nameIdx] || 'anonymous'}`, body: sliced.body });
      }
    }
  }
  return out;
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

// ==================== 模块化检查组（按逻辑域拆解，单一 ctx 管线执行） ====================

function checkTypographyAndCoreMotion(ctx) {
  const { cleanCss, blocks, html, js, passes, warns, fails } = ctx;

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

  // 1b. 核心正文/按钮/输入框/表格/代码区 < 12px 过密字号下限拦截（解析 --fs-* 变量）
  if (!/@micro-text-ok/i.test(ctx.css)) {
    const fsTokenPx = new Map();
    for (const blk of blocks) {
      if (blk.context.length > 0) continue;
      const sels = splitSelectorList(stripCssComments(blk.selector));
      if (!sels.some((s) => isPureRootSelector(s))) continue;
      for (const rawDecl of blk.decls) {
        const decl = stripCssComments(rawDecl).trim();
        const m = decl.match(/^(--(?:fs|text|font-size)-[\w-]+)\s*:\s*([^;]+)$/i);
        if (!m) continue;
        const px = parseLengthPx(m[2]);
        if (px !== null) fsTokenPx.set(m[1], px);
      }
    }
    const resolveFontPx = (rawVal) => {
      const cleaned = stripImp(rawVal);
      const lit = parseLengthPx(cleaned);
      if (lit !== null) return lit;
      const vmRef = cleaned.match(/^var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/i);
      if (vmRef) {
        if (fsTokenPx.has(vmRef[1])) return fsTokenPx.get(vmRef[1]);
        if (vmRef[2]) return parseLengthPx(vmRef[2]);
      }
      return null;
    };
    const CORE_READABLE_SEL_RE =
      /(?:^|[\s,>+~])(?:html|body|p|td|pre|button|input|select|textarea|\.(?:btn|control|search-input|code-cell|code-scroll|faq-body|narration-body|check-title|check-label|check-hint|dialog-note))(?:$|[\s,:.[>+~])/i;
    const MICRO_ALLOWED_SEL_RE =
      /\.(?:kicker|eyebrow|unit|badge|tag|pill|meta|ln-cell|caption|label|sub|hint|count|cap|bounds|ver|kbd|footer)/i;

    const microFontHits = [];
    for (const blk of blocks) {
      if (blk.context.some((c) => /@media/i.test(c))) continue;
      const rawSel = blk.selector;
      if (/@micro-text-ok/i.test(rawSel)) continue;
      const dm = getDeclMap(blk);
      const fsDecl = dm.get('font-size');
      if (!fsDecl || /@micro-text-ok/i.test(fsDecl.raw)) continue;
      const px = resolveFontPx(fsDecl.val);
      if (px === null || px >= 12) continue;
      for (const s of splitSelectorList(stripCssComments(rawSel))) {
        const st = s.trim();
        if (!st || /::(?:before|after)\b/i.test(st)) continue;
        if (CORE_READABLE_SEL_RE.test(st) && !MICRO_ALLOWED_SEL_RE.test(st)) {
          microFontHits.push(`${st} (${px}px)`);
        }
      }
    }
    const uniqMicro = [...new Set(microFontHits)];
    if (uniqMicro.length >= 3) {
      fails.push(`核心正文/按钮/输入框/代码区大面积使用 < 12px 过密字号（${uniqMicro.length} 处：${uniqMicro.slice(0, 5).join('；')}）：常规交互与阅读区建议 >= 12–14px，仅辅助角标/表头元信息可用 11px（特殊场景可加 /* @micro-text-ok */）。`);
    } else if (uniqMicro.length > 0) {
      warns.push(`检测到 ${uniqMicro.length} 处常规控件/正文使用 < 12px 字号（${uniqMicro.join('；')}），建议提升至 >= 12px。`);
    } else {
      passes.push('正文与核心交互控件无 < 12px 过密字号');
    }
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
}

function checkA11yScrollAndEmoji(ctx) {
  const { isHtml, cleanCss, blocks, html, js, passes, warns, fails } = ctx;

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
}

function checkDarkThemeAndTokens(ctx) {
  const { isHtml, css, cleanCss, blocks, html, strictNoOvershoot, passes, warns, fails } = ctx;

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
}

function checkInlineAndResponsive(ctx) {
  const { isHtml, blocks, html, js, passes, warns, fails } = ctx;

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

  // 13c) 宽幅 SVG 真实渲染等效字号可读性（含内部 <g id> 的 JS 动态注入文本，按 minFont * (渲染宽 / viewBox宽) >= 9.5px）
  if (isHtml) {
    const svgSmallFontFails = [];
    for (const m of html.matchAll(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi)) {
      const attrs = m[1];
      const inner = m[2];
      const vbMatch = attrs.match(/viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
      if (!vbMatch) continue;
      const vbW = Number.parseFloat(vbMatch[1]);
      if (vbW < 400) continue;
      const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
      const classMatch = attrs.match(/\bclass=["']([^"']+)["']/i);
      const classes = classMatch ? classMatch[1].trim().split(/\s+/) : [];

      // 收集自身及内部所有带 id 子容器（如 #nodesLayer / #topoNodes / #rpcLayer）在 JS 中注入的 <text> 字号
      const targetIds = [];
      if (idMatch) targetIds.push(idMatch[1]);
      for (const childIdM of inner.matchAll(/\bid=["']([^"']+)["']/gi)) {
        targetIds.push(childIdM[1]);
      }

      const fontSizes = [...inner.matchAll(/<text\b[^>]*font-size=["']?([\d.]+)(?:px)?["']?/gi)].map((fm) =>
        Number.parseFloat(fm[1]),
      );
      let hasSvgText = /<text\b/i.test(inner);
      if (js && targetIds.length > 0) {
        for (const fn of ctx.jsFunctions) {
          const writesTarget = targetIds.some(
            (tid) =>
              new RegExp(`['"]${escapeRegExp(tid)}['"]`).test(fn.body) ||
              new RegExp(`\\b${escapeRegExp(tid)}\\b`).test(fn.body),
          );
          if (!writesTarget) continue;
          if (/<text\b|createElementNS\([^)]*svg/i.test(fn.body)) {
            const matchesText = [...fn.body.matchAll(/<text\b[^>]*font-size=["']?([\d.]+)(?:px)?["']?/gi)];
            const matchesAttr = [...fn.body.matchAll(/['"]font-size['"]\s*[,:]\s*['"]?([\d.]+)(?:px)?['"]?/gi)];
            if (matchesText.length > 0 || matchesAttr.length > 0) {
              hasSvgText = true;
              for (const fm of matchesText) fontSizes.push(Number.parseFloat(fm[1]));
              for (const fm of matchesAttr) fontSizes.push(Number.parseFloat(fm[1]));
            }
          }
        }
      }
      if (!hasSvgText) continue;
      const minFont = fontSizes.length > 0 ? Math.min(...fontSizes) : 12;

      // 计算窄屏最窄实际渲染宽：若声明了 min-width / 固定 width 按该值，否则按 375px 视口下 343px
      let scalesFullWidth = false;
      let effectiveMinRenderW = null;
      const selMatchRe = new RegExp(`(?:^|[\\s,])(?:svg${idMatch ? `|#${escapeRegExp(idMatch[1])}` : ''}${classes.map((c) => `|\\.${escapeRegExp(c)}`).join('')})(?:$|[\\s,])`, 'i');
      for (const blk of blocks) {
        if (!selMatchRe.test(stripCssComments(blk.selector))) continue;
        const dm = getDeclMap(blk);
        if (/^100%$/i.test(dm.get('width')?.val || '')) scalesFullWidth = true;
        const mw = parseLengthPx(dm.get('min-width')?.val || dm.get('min-inline-size')?.val);
        if (mw !== null) {
          effectiveMinRenderW = effectiveMinRenderW === null ? mw : Math.min(effectiveMinRenderW, mw);
        }
        const explicitW = parseLengthPx(dm.get('width')?.val);
        if (explicitW !== null) {
          effectiveMinRenderW = effectiveMinRenderW === null ? explicitW : Math.min(effectiveMinRenderW, explicitW);
        }
      }
      if (scalesFullWidth || effectiveMinRenderW !== null) {
        const renderW = effectiveMinRenderW !== null ? effectiveMinRenderW : 343;
        const equiv = (minFont * renderW) / vbW;
        if (equiv < 9.5) {
          svgSmallFontFails.push(
            `${idMatch ? `#${idMatch[1]}` : 'svg'} (viewBox 宽 ${vbW}, 最小字号 ${minFont}px, 最窄渲染宽 ${renderW}px → 等效 ${equiv.toFixed(1)}px)`,
          );
        }
      }
    }
    if (svgSmallFontFails.length > 0) {
      fails.push(`宽幅 SVG 窄屏字号过小（${svgSmallFontFails.join('；')}）：请提高 SVG 内 font-size 或加大 min-width，确保 minFont × (渲染宽 / viewBox宽) >= 9.5px。`);
    } else {
      passes.push('宽幅 SVG 窄屏等效字号可读');
    }
  }

  // 13d) 移动端触控热区（涵盖 button/chip/tab + <input type="range"> 与 <input type="number">）& 桌面端裸 checkbox
  const INTERACTIVE_UI_RE =
    /(?:^|[\s,])(?:\.(?:[\w-]*btn[\w-]*|filter-chip|domain-chip|preset-chip|matrix-cell|mobile-sort-chip|view-tab|code-tab|nav-link|toc-dialog-link|slider-range|slider-num)|summary|button|input\[type=["']?(?:range|number)["']?\])(?:$|[\s,:.[])/i;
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
  // 额外检查 HTML 中实际存在的 <input type="range"> 与 <input type="number"> 在移动端是否具备 >= 36px 热区
  if (isHtml) {
    const tallInputSels = [];
    for (const blk of blocks) {
      const mMax = extractMaxWidthFromContext(blk.context);
      const isGlobalOrMobile = blk.context.length === 0 || (mMax !== null && mMax <= 860);
      if (!isGlobalOrMobile) continue;
      const dm = getDeclMap(blk);
      const mh = parseLengthPx(dm.get('min-height')?.val || dm.get('height')?.val);
      if (mh !== null && mh >= 36) {
        tallInputSels.push(...splitSelectorList(stripCssComments(blk.selector)));
      }
    }
    const checkInputTouch = (typeName) => {
      const re = new RegExp(`<input\\b[^>]*type=["']?${typeName}["']?[^>]*>`, 'gi');
      const matches = [...html.matchAll(re)];
      if (matches.length === 0) return;
      let covered = false;
      for (const m of matches) {
        const clsM = m[0].match(/\bclass=["']([^"']+)["']/i);
        const idM = m[0].match(/\bid=["']([^"']+)["']/i);
        const classes = clsM ? clsM[1].trim().split(/\s+/) : [];
        const matchTokens = [
          new RegExp(`(?:^|[\\s>+~])input(?:\\[type=["']?${typeName}["']?\\])?(?:$|[\\s:+~>])`, 'i'),
          ...classes.map((c) => new RegExp(`\\.${escapeRegExp(c)}(?![\\w-])`)),
          ...(idM ? [new RegExp(`#${escapeRegExp(idM[1])}(?![\\w-])`)] : []),
        ];
        if (tallInputSels.some((sel) => matchTokens.some((rx) => rx.test(sel)))) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        mobileTouchWarns.push(`input[type="${typeName}"] 在移动端断点未设置 >= 36px 触控热区`);
      }
    };
    checkInputTouch('range');
    checkInputTouch('number');
  }
  if (mobileTouchFails.length > 0) {
    fails.push(`移动端触控热区不足 36px（${[...new Set(mobileTouchFails)].slice(0, 4).join('；')}）。`);
  } else {
    passes.push('移动端显式触控热区无低于 36px 硬伤');
  }
  if (mobileTouchWarns.length > 0) {
    warns.push(`小屏触控热区偏紧凑或未随断点放大（${[...new Set(mobileTouchWarns)].slice(0, 4).join('；')}），移动端建议 >= 44px。`);
  }

  // 13e) 手机断点藏图标误伤纯图标按钮拦截（如 .topbar-actions .icon { display: none } 误伤 #themeToggle）
  if (isHtml && !/@icon-hide-ok/i.test(ctx.css)) {
    const calcSpec = (sel) => {
      const s = stripBracketsAndParens(sel.replace(/::[\w-]+/g, ''));
      const ids = (sel.match(/#[\w-]+/g) || []).length;
      const clsAttr = (sel.match(/\.[\w-]+|\[[^\]]+\]|:(?!not\(|is\(|where\()[\w-]+/g) || []).length;
      const tags = (s.match(/(?:^|[\s>+~])[a-z][a-z0-9-]*/gi) || []).length;
      return ids * 10000 + clsAttr * 100 + tags;
    };

    // 扫描 HTML 中所有无可见文字的纯图标按钮，同时提取其父容器类与内部 <svg> 类
    const pureIconButtons = [];
    const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
    for (const bm of html.matchAll(btnRe)) {
      const attrs = bm[1];
      const inner = bm[2];
      if (!/<svg\b/i.test(inner)) continue;
      const visibleText = inner
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
        .replace(/<[^>]*\bclass=["'][^"']*(?:visually-hidden|sr-only)[^"']*["'][^>]*>[\s\S]*?<\/[^>]+>/gi, '')
        .replace(/<[^>]+>/g, '')
        .trim();
      if (visibleText.length > 0) continue;

      const idM = attrs.match(/\bid=["']([^"']+)["']/i);
      const clsM = attrs.match(/\bclass=["']([^"']+)["']/i);
      const btnClasses = clsM ? clsM[1].trim().split(/\s+/).filter(Boolean) : [];
      const svgClasses = new Set();
      for (const sm of inner.matchAll(/<svg\b([^>]*)>/gi)) {
        const scM = sm[1].match(/\bclass=["']([^"']+)["']/i);
        if (scM) scM[1].trim().split(/\s+/).filter(Boolean).forEach((c) => svgClasses.add(c));
      }

      // 向上回溯最近的开放祖先标签提取容器 class（如 topbar-actions / header / nav）
      const before = html.slice(Math.max(0, (bm.index ?? 0) - 1600), bm.index ?? 0);
      const ancestorClasses = new Set();
      const openStack = [];
      for (const tm of before.matchAll(/<(\/?)([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
        const isClose = tm[1] === '/';
        const tag = tm[2].toLowerCase();
        if (/^(?:input|br|hr|img|meta|link|path|circle|rect|line|polygon)$/i.test(tag)) continue;
        if (isClose) {
          for (let k = openStack.length - 1; k >= 0; k -= 1) {
            if (openStack[k].tag === tag) {
              openStack.splice(k, 1);
              break;
            }
          }
        } else if (!/\/\s*$/.test(tm[3])) {
          const acM = tm[3].match(/\bclass=["']([^"']+)["']/i);
          openStack.push({ tag, classes: acM ? acM[1].trim().split(/\s+/).filter(Boolean) : [] });
        }
      }
      for (const anc of openStack) anc.classes.forEach((c) => ancestorClasses.add(c));

      pureIconButtons.push({
        label: idM ? `#${idM[1]}` : (btnClasses[0] ? `.${btnClasses[0]}` : '<button>'),
        id: idM ? idM[1] : null,
        btnClasses,
        svgClasses: [...svgClasses],
        ancestorClasses: [...ancestorClasses],
      });
    }

    if (pureIconButtons.length > 0) {
      const hiddenIconHits = [];
      const selectorTargetsBtnSvg = (sel, btn) => {
        const s = sel.trim();
        if (/:not\(\s*(?:\.btn-icon|#[\w-]+)\s*\)/i.test(s)) {
          if (btn.btnClasses.some((c) => s.includes(`:not(.${c})`)) || (btn.id && s.includes(`:not(#${btn.id})`))) {
            return false;
          }
        }
        const parts = s.split(/\s*[>+~]\s*|\s+/).filter(Boolean);
        if (parts.length === 0) return false;
        const last = parts[parts.length - 1];
        const targetsSvg =
          /^svg\b/i.test(last) ||
          btn.svgClasses.some((c) => new RegExp(`\\.${escapeRegExp(c)}(?![\\w-])`).test(last));
        if (!targetsSvg) return false;
        if (parts.length === 1) return true;
        const ancestorsPart = parts.slice(0, -1);
        return ancestorsPart.every((part) => {
          const clsMatches = [...part.matchAll(/\.([\w-]+)/g)].map((x) => x[1]);
          const idMatches = [...part.matchAll(/#([\w-]+)/g)].map((x) => x[1]);
          if (idMatches.length > 0 && (!btn.id || !idMatches.includes(btn.id))) return false;
          if (clsMatches.length > 0) {
            const allCtx = new Set([...btn.btnClasses, ...btn.ancestorClasses]);
            return clsMatches.every((c) => allCtx.has(c));
          }
          return /^(?:header|nav|div|section|aside|main|button|body|html)$/i.test(part.replace(/:[\w-]+/g, ''));
        });
      };

      for (const blk of blocks) {
        const mMax = extractMaxWidthFromContext(blk.context);
        if (mMax === null || mMax > 860) continue;
        if (/@icon-hide-ok/i.test(blk.selector)) continue;
        const dm = getDeclMap(blk);
        const disp = dm.get('display');
        const wPx = parseLengthPx(dm.get('width')?.val);
        const hPx = parseLengthPx(dm.get('height')?.val);
        const hides = (disp && /^none(?:\s*!important)?$/i.test(disp.val) && !/@icon-hide-ok/i.test(disp.raw)) || wPx === 0 || hPx === 0;
        if (!hides) continue;

        for (const sel of splitSelectorList(stripCssComments(blk.selector))) {
          const hideSpec = calcSpec(sel);
          for (const btn of pureIconButtons) {
            if (!selectorTargetsBtnSvg(sel, btn)) continue;
            // 检查是否对浅色（无 data-theme="dark"）与深色都存在更高特异度的显式 display 恢复规则
            const hasLightRestore = blocks.some((other) => {
              const odm = getDeclMap(other);
              const od = odm.get('display')?.val || '';
              if (!/^(?:block|inline-block|inline|flex|grid)(?:\s*!important)?$/i.test(od)) return false;
              const oSels = splitSelectorList(stripCssComments(other.selector));
              return oSels.some((os) => {
                if (/\[data-theme=["']?dark["']?\]|\.dark(?![\w-])/i.test(os)) return false;
                if (!selectorTargetsBtnSvg(os, btn)) return false;
                const oSpec = calcSpec(os);
                const oMax = extractMaxWidthFromContext(other.context);
                return oSpec > hideSpec || (oSpec === hideSpec && oMax !== null && oMax <= mMax);
              });
            });
            if (!hasLightRestore) {
              hiddenIconHits.push(`@media(<= ${mMax}px) ${sel} 误隐藏纯图标按钮 ${btn.label} 的内部 <svg>`);
            }
          }
        }
      }

      if (hiddenIconHits.length > 0) {
        fails.push(`手机断点藏图标误伤纯图标按钮（${[...new Set(hiddenIconHits)].slice(0, 3).join('；')}）：纯图标按钮失去内部 SVG 后会变成空方块，请加 :not(.btn-icon) 或改用专属文字按钮图标类（确需隐藏可加 /* @icon-hide-ok */）。`);
      } else {
        passes.push('手机断点未误伤纯图标按钮内部 <svg>');
      }
    }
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
}

function checkInteractionStability(ctx) {
  const { isHtml, css, blocks, html, js, inputHandlers, jsFunctions, passes, warns, fails } = ctx;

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

  // 19. 数值输入框判空防误触发 0（禁止在 input 事件中对未判空字符串直接调用 Number() / 一元 +）
  if (isHtml && js) {
    const rangeInputIds = new Set();
    for (const im of html.matchAll(/<input\b([^>]*)>/gi)) {
      if (/\btype\s*=\s*["']?range["']?/i.test(im[1])) {
        const idm = im[1].match(/\bid\s*=\s*["']([^"']+)["']/i);
        if (idm) rangeInputIds.add(idm[1]);
      }
    }
    const isRangeIdent = (expr) => {
      if (!expr) return false;
      const last = expr.split('.').pop().trim();
      return /(?:range|slider)/i.test(last) || rangeInputIds.has(last);
    };
    const hasEmptyGuardFor = (body, expr) => {
      const e = escapeRegExp(expr.trim());
      return [
        new RegExp(`${e}\\s*(?:\\.\\s*trim\\s*\\(\\s*\\)\\s*)?(?:===?|!==?)\\s*['"]['"]`),
        new RegExp(`['"]['"]\\s*(?:===?|!==?)\\s*${e}(?:\\s*\\.\\s*trim\\s*\\(\\s*\\))?`),
        new RegExp(`${e}\\s*(?:\\.\\s*trim\\s*\\(\\s*\\)\\s*)?\\.\\s*length\\s*(?:===?\\s*0|!==?\\s*0|>\\s*0|<\\s*1)`),
        new RegExp(`(?<![A-Za-z0-9_$.])!\\s*${e}(?:\\s*\\.\\s*trim\\s*\\(\\s*\\))?(?![A-Za-z0-9_$.])`),
      ].some((re) => re.test(body));
    };

    const emptyNumberFails = [];
    let checkedNumericInputHandlers = 0;

    for (const h of inputHandlers) {
      if (/@empty-number-ok/i.test(h.body)) continue;
      if (isRangeIdent(h.receiver)) continue;

      // 收集本处理函数内从非 range 输入框 .value 派生的字符串局部变量
      const valVars = new Map();
      for (const vm of h.body.matchAll(
        /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$.]*)\.value(?:\s*\.\s*trim\s*\(\s*\))?/g,
      )) {
        const varName = vm[1];
        const owner = vm[2];
        if (!isRangeIdent(owner)) {
          valVars.set(varName, `${owner}.value`);
        }
      }

      let foundNumParse = false;
      let hasUnguarded = false;

      // 形式 A：直接 Number(owner.value[.trim()]) 或一元 +owner.value[.trim()]
      const directPatterns = [
        /\bNumber\s*\(\s*([A-Za-z_$][\w$.]*)\.value(?:\s*\.\s*trim\s*\(\s*\))?\s*\)/g,
        /(?:^|[=(?:,;!&|[\n])\s*\+\s*([A-Za-z_$][\w$.]*)\.value(?:\s*\.\s*trim\s*\(\s*\))?(?![A-Za-z0-9_$.])/g,
      ];
      for (const re of directPatterns) {
        for (const dm of h.body.matchAll(re)) {
          const owner = dm[1];
          if (isRangeIdent(owner)) continue;
          foundNumParse = true;
          const valExpr = `${owner}.value`;
          if (!hasEmptyGuardFor(h.body, valExpr)) {
            hasUnguarded = true;
          }
        }
      }

      // 形式 B：Number(localVar[.trim()]) 或一元 +localVar
      if (valVars.size > 0) {
        for (const [varName, srcExpr] of valVars.entries()) {
          const vEsc = escapeRegExp(varName);
          const varParseRe = new RegExp(
            `(?:\\bNumber\\s*\\(\\s*${vEsc}(?:\\s*\\.\\s*trim\\s*\\(\\s*\\))?\\s*\\)|(?:^|[=(?:,;!&|[\\n])\\s*\\+\\s*${vEsc}(?:\\s*\\.\\s*trim\\s*\\(\\s*\\))?(?![A-Za-z0-9_$.]))`,
          );
          if (varParseRe.test(h.body)) {
            foundNumParse = true;
            if (!hasEmptyGuardFor(h.body, varName) && !hasEmptyGuardFor(h.body, srcExpr)) {
              hasUnguarded = true;
            }
          }
        }
      }

      if (foundNumParse) {
        checkedNumericInputHandlers += 1;
        if (hasUnguarded) {
          emptyNumberFails.push(h.receiver ? `${h.receiver} input 监听` : 'input 事件监听');
        }
      }
    }

    if (emptyNumberFails.length > 0) {
      fails.push(
        `检测到 ${emptyNumberFails.length} 处 input 事件未判空直接对输入框值调用 Number() / 一元 +（${[...new Set(emptyNumberFails)].slice(0, 4).join('；')}）：用户清空重输时 Number("") 会被误判为 0 并触发状态/筛选跳变，请先校验 value.trim() !== ''（特殊场景可加 /* @empty-number-ok */）。`,
      );
    } else if (checkedNumericInputHandlers > 0) {
      passes.push(`input 事件数值解析前均已判空防误触发 0（共检查 ${checkedNumericInputHandlers} 处）`);
    }
  }

  // 20. 声明了 CSS transition 的 SVG 指示节点禁止用 innerHTML = '' / replaceChildren() 全量销毁重建
  if (isHtml && js) {
    const transitionedClasses = new Set();
    for (const blk of blocks) {
      if (blk.context.some((c) => /prefers-reduced-motion\s*:\s*reduce/i.test(c))) continue;
      const dm = getDeclMap(blk);
      const tr = dm.get('transition')?.val || '';
      const tp = dm.get('transition-property')?.val || '';
      const hasActiveTransition =
        (tr && !/^(?:none|inherit|initial|unset)(?:\s*!important)?$/i.test(tr) && !/\b0m?s\b/.test(tr)) ||
        (tp && !/^(?:none|inherit|initial|unset)(?:\s*!important)?$/i.test(tp));
      if (!hasActiveTransition) continue;
      const sel = stripCssComments(blk.selector).trim();
      for (const s of splitSelectorList(sel)) {
        if (/::(?:before|after)\b/i.test(s)) continue;
        for (const cm of s.matchAll(/\.([A-Za-z_-][\w-]*)/g)) {
          transitionedClasses.add(cm[1]);
        }
      }
    }

    if (transitionedClasses.size > 0) {
      const fns = jsFunctions;
      const svgRebuildFails = [];

      for (const fn of fns) {
        if (/@svg-rebuild-ok/i.test(fn.body)) continue;
        const clearTargets = new Set();
        let hasAnonClear = false;
        for (const cm of fn.body.matchAll(
          /([A-Za-z_$][\w$.]*)\s*\.\s*(?:innerHTML\s*=\s*(?:['"`]\s*['"`])|replaceChildren\s*\(\s*\))/g,
        )) {
          clearTargets.add(cm[1]);
        }
        if (/\)\s*\.\s*(?:innerHTML\s*=\s*(?:['"`]\s*['"`])|replaceChildren\s*\(\s*\))/.test(fn.body)) {
          hasAnonClear = true;
        }
        const hasTemplateOverwrite = /(?:[A-Za-z_$][\w$.]*|\))\s*\.\s*innerHTML\s*=\s*(?!['"`]\s*['"`])/.test(fn.body);
        if (clearTargets.size === 0 && !hasAnonClear && !hasTemplateOverwrite) continue;

        const hasSvgDomCreate = /(?:createElementNS\s*\(\s*['"]http:\/\/www\.w3\.org\/2000\/svg['"]|\bsvgEl\s*\()/i.test(fn.body);
        for (const cls of transitionedClasses) {
          const cEsc = escapeRegExp(cls);
          // 方式 1：模板字符串直接注入带过渡类的 SVG 元素
          const svgMarkupMatch =
            hasTemplateOverwrite &&
            new RegExp(`<(?:g|circle|rect|line|path|polygon|polyline|ellipse|text)\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${cEsc}\\b`, 'i').test(fn.body);

          // 方式 2：先清空 SVG 容器（innerHTML = '' / replaceChildren()），再同函数内重建并 append 带过渡类的 SVG 节点
          let svgDomRebuildMatch = false;
          if ((clearTargets.size > 0 || hasAnonClear) && hasSvgDomCreate) {
            const clsAssignRe = new RegExp(
              `(?:\\bclass\\s*:\\s*['"][^'"]*\\b${cEsc}\\b|setAttribute\\s*\\(\\s*['"]class['"]\\s*,\\s*['"][^'"]*\\b${cEsc}\\b|classList\\.add\\s*\\(\\s*['"]${cEsc}['"])`,
            );
            if (clsAssignRe.test(fn.body)) {
              if (hasAnonClear && /\.\s*(?:appendChild|append)\s*\(/.test(fn.body)) {
                svgDomRebuildMatch = true;
              } else {
                for (const t of clearTargets) {
                  const tEsc = escapeRegExp(t);
                  if (new RegExp(`\\b${tEsc}\\s*\\.\\s*(?:appendChild|append)\\s*\\(`).test(fn.body)) {
                    svgDomRebuildMatch = true;
                    break;
                  }
                }
              }
            }
          }

          if (svgMarkupMatch || svgDomRebuildMatch) {
            svgRebuildFails.push(`${fn.name}() 中 SVG 过渡节点 .${cls}`);
          }
        }
      }

      if (svgRebuildFails.length > 0) {
        fails.push(
          `检测到 ${svgRebuildFails.length} 处带 CSS transition 的 SVG 指示节点被 innerHTML / replaceChildren 全量销毁重建（${[...new Set(svgRebuildFails)].slice(0, 4).join('；')}）：重绘会打断过渡动效，请改为原地更新 transform / 属性（确需重建可加 /* @svg-rebuild-ok */）。`,
        );
      } else {
        passes.push('带 CSS transition 的 SVG 指示节点无 innerHTML 全量销毁重建隐患');
      }
    }
  }

  // 21. 提醒：高频交互列表/芯片容器经 innerHTML 全量重建时的焦点保持（Focus Preservation）
  if (isHtml && js) {
    const cleanJs = stripJsCommentsKeepAnnotations(js);
    if (!/@focus-preserve-ok/i.test(cleanJs)) {
      const fns = jsFunctions;
      const rebuildFns = [];
      const INTERACTIVE_REBUILD_RE =
        /(?:type\s*=\s*['"]checkbox['"]|<input\b[^>]*type\s*=\s*["']?checkbox|role\s*=\s*["']?switch|aria-pressed|toggle-chip|prio-btns|switch-input)/i;

      for (const fn of fns) {
        const wipesContainer = /(?:[A-Za-z_$][\w$.]*|\))\s*\.\s*(?:innerHTML\s*=|replaceChildren\s*\()/.test(fn.body);
        if (!wipesContainer) continue;
        if (INTERACTIVE_REBUILD_RE.test(fn.body)) {
          rebuildFns.push(fn.name);
        }
      }

      if (rebuildFns.length > 0) {
        const hasFocusKeyPattern = /data-focus-key|dataset\.focusKey|\bfocusKey\b|\brestoreFocus\b|\bpreserveFocus\b/i.test(cleanJs);
        const hasActiveElRestore = fns.some(
          (fn) => /document\.activeElement/.test(fn.body) && /\.focus\s*\(/.test(fn.body),
        );
        if (hasFocusKeyPattern || hasActiveElRestore) {
          passes.push('高频交互列表/芯片容器重建已具备焦点保持机制');
        } else {
          warns.push(
            `检测到高频交互列表/芯片容器（${[...new Set(rebuildFns)].slice(0, 4).join('、')}）经 innerHTML / replaceChildren 全量重建，但未检测到焦点保持逻辑：建议在 render() 前记录当前聚焦节点的稳定标识（如 data-focus-key），重绘后若焦点丢失则恢复到对应新节点（无需恢复可加 /* @focus-preserve-ok */）。`,
          );
        }
      }
    }
  }

  // 21b. 提醒：带 CSS transition 的高频 HTML 状态控件被 innerHTML 暴力重建（掐死过渡动画）及可点击控件过渡手感一致性
  if (isHtml && !/@dom-rebuild-ok/i.test(css) && !/@dom-rebuild-ok/i.test(js)) {
    const transitionedHtmlControls = new Set();
    const clickableClasses = new Set();
    const transitionedAnyClass = new Set();
    let hasBtnTransition = false;

    const STATE_CTRL_CLASS_RE = /(?:switch|toggle|check-(?:item|card|box|row)|checkbox|chip|seg-btn|svc-row|policy-row|rule-row|list-item|nav-item|file-tab)/i;
    const SVG_ONLY_CLASS_RE = /^(?:svg-|node-|edge-|topo-|ruler-|cursor-|bar-|ring-|arc-|line-|dot-)/i;

    for (const blk of blocks) {
      if (blk.context.some((c) => /prefers-reduced-motion\s*:\s*reduce/i.test(c))) continue;
      const sel = stripCssComments(blk.selector).trim();
      if (!sel || /^@/.test(sel)) continue;
      const dm = getDeclMap(blk);
      const tr = dm.get('transition')?.val || '';
      const tp = dm.get('transition-property')?.val || '';
      const hasTr =
        (tr && !/^(?:none|inherit|initial|unset)(?:\s*!important)?$/i.test(tr) && !/\b0m?s\b/.test(tr)) ||
        (tp && !/^(?:none|inherit|initial|unset)(?:\s*!important)?$/i.test(tp));
      const isPointer = /^pointer\b/i.test(dm.get('cursor')?.val || '');

      for (const s of splitSelectorList(sel)) {
        if (/::(?:before|after)\b|:disabled\b|\[disabled\]/i.test(s)) continue;
        if (hasTr && /(?:^|[\s>+~])(?:\.btn\b|button\b)/i.test(s)) hasBtnTransition = true;
        const classes = [...s.matchAll(/\.([A-Za-z_-][\w-]*)/g)].map((m) => m[1]);
        const targetCls = classes.at(-1);
        if (!targetCls) continue;
        if (hasTr) {
          transitionedAnyClass.add(targetCls);
          if (STATE_CTRL_CLASS_RE.test(targetCls) && !SVG_ONLY_CLASS_RE.test(targetCls)) {
            transitionedHtmlControls.add(targetCls);
          }
        }
        if (isPointer && !/(?:disabled|readonly|sr-only)/i.test(targetCls) && !/^(?:is-|has-|active|selected|open|closed)/i.test(targetCls)) {
          clickableClasses.add(targetCls);
        }
      }
    }

    if (js && transitionedHtmlControls.size > 0) {
      const htmlRebuildWarns = [];
      for (const fn of jsFunctions) {
        if (/@(?:dom-rebuild-ok|svg-rebuild-ok)/i.test(fn.body)) continue;
        const wipes = /(?:[A-Za-z_$][\w$.]*|\))\s*\.\s*(?:innerHTML\s*=|replaceChildren\s*\()/.test(fn.body);
        if (!wipes) continue;
        for (const cls of transitionedHtmlControls) {
          const cEsc = escapeRegExp(cls);
          const htmlInjectRe = new RegExp(
            `(?:<(?:div|li|label|button|input|span|article|a)\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${cEsc}\\b|className\\s*=\\s*[^;\\n]*\\b${cEsc}\\b|classList\\.add\\s*\\(\\s*['"]${cEsc}['"])`,
            'i',
          );
          if (htmlInjectRe.test(fn.body)) {
            htmlRebuildWarns.push(`${fn.name}() 重建 .${cls}`);
          }
        }
      }
      if (htmlRebuildWarns.length > 0) {
        warns.push(
          `检测到高频状态控件带 CSS transition 却在交互重绘中经 innerHTML/replaceChildren 全量重建（${[...new Set(htmlRebuildWarns)].slice(0, 4).join('；')}）：整块重建会打断开关/勾选项的过渡动画，建议仅在状态切换时就地更新 class / aria-* / checked 属性（确需重建可加 /* @dom-rebuild-ok */）。`,
        );
      }
    }

    if (hasBtnTransition && clickableClasses.size >= 3) {
      const missingTr = [...clickableClasses].filter((c) => !transitionedAnyClass.has(c) && !/^(?:btn|button)$/i.test(c));
      if (missingTr.length >= 2) {
        warns.push(
          `检测到全站可点击控件过渡手感不统一（主按钮已配 transition，但 ${missingTr.length} 类 cursor: pointer 控件缺失 transition：${missingTr.slice(0, 5).map((c) => `.${c}`).join('、')}）：建议统一补齐背景/边框/微压过渡，消除左右区手感割裂（故意静切可加 /* @dom-rebuild-ok */）。`,
        );
      }
    }
  }
}

const JS_KEYWORDS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import',
  'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
  'async', 'from', 'as', 'get', 'set', 'arguments', 'NaN', 'Infinity', 'globalThis',
]);

const JS_EXPR_PREFIX_KEYWORDS = new Set([
  'return', 'typeof', 'void', 'delete', 'in', 'instanceof', 'new', 'throw', 'case', 'yield',
  'await', 'of', 'else', 'do', 'export', 'default',
]);

const JS_BROWSER_GLOBALS = new Set([
  'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'console',
  'Math', 'Number', 'String', 'Boolean', 'Object', 'Array', 'Date', 'RegExp', 'JSON', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Promise', 'Symbol', 'BigInt', 'Error',
  'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError',
  'Proxy', 'Reflect', 'Intl', 'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData',
  'Headers', 'Request', 'Response', 'AbortController', 'AbortSignal', 'Event', 'CustomEvent',
  'MouseEvent', 'KeyboardEvent', 'InputEvent', 'FocusEvent', 'PointerEvent', 'WheelEvent', 'TouchEvent',
  'MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver', 'DOMParser',
  'XMLSerializer', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'HTMLInputElement', 'HTMLButtonElement',
  'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'DocumentFragment', 'CSS',
  'CSSStyleSheet', 'AudioContext', 'CanvasRenderingContext2D', 'WebSocket', 'EventSource', 'Worker',
  'BroadcastChannel', 'MessageChannel', 'TextEncoder', 'TextDecoder', 'Crypto', 'SubtleCrypto', 'crypto',
  'performance', 'screen', 'visualViewport', 'devicePixelRatio', 'innerWidth', 'innerHeight', 'outerWidth',
  'outerHeight', 'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset', 'matchMedia', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
  'fetch', 'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'scrollTo', 'scrollBy', 'atob', 'btoa',
  'encodeURI', 'decodeURI', 'encodeURIComponent', 'decodeURIComponent', 'escape', 'unescape',
  'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'eval', 'Uint8Array', 'Int8Array', 'Uint8ClampedArray',
  'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'ArrayBuffer', 'DataView', 'SharedArrayBuffer', 'Atomics',
  'indexedDB', 'caches', 'self', 'top', 'parent', 'frames', 'opener', 'name', 'closed', 'status',
  'customElements', 'getSelection', 'postMessage', 'addEventListener', 'removeEventListener',
  'dispatchEvent', 'reportError', 'DOMException', 'Image', 'Audio', 'Option', 'Range', 'NodeFilter',
  'TreeWalker', 'ClipboardItem', 'Notification', 'SpeechSynthesisUtterance', 'speechSynthesis',
  'Temporal', 'Sanitizer', 'navigation', 'scheduler', 'cookieStore', 'origin', 'isSecureContext',
  'crossOriginIsolated', 'event', 'Animation', 'KeyframeEffect',
]);

function tokenizeJsForScope(code) {
  const tokens = [];
  const declaredGlobals = new Set();
  const tplBraceStack = [];
  let line = 1;
  let i = 0;

  const lastTok = () => (tokens.length ? tokens[tokens.length - 1] : null);
  const canStartRegex = () => {
    const prev = lastTok();
    if (!prev) return true;
    if (prev.type === 'literal') return false;
    if (prev.type === 'ident') return JS_EXPR_PREFIX_KEYWORDS.has(prev.value);
    if (prev.type === 'punct') {
      return ![')', ']', '++', '--'].includes(prev.value);
    }
    return true;
  };

  const scanTemplateChunk = () => {
    while (i < code.length) {
      const ch = code[i];
      if (ch === '\n') { line += 1; i += 1; continue; }
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') {
        i += 1;
        tokens.push({ type: 'literal', value: '`', line });
        return;
      }
      if (ch === '$' && code[i + 1] === '{') {
        i += 2;
        tplBraceStack.push(0);
        tokens.push({ type: 'punct', value: '${', line });
        return;
      }
      i += 1;
    }
  };

  while (i < code.length) {
    const ch = code[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    if (/\s/.test(ch)) { i += 1; continue; }

    // 行注释
    if (ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i + 2);
      const comment = end === -1 ? code.slice(i) : code.slice(i, end);
      const gm = comment.match(/@globals\s+([A-Za-z0-9_$,\s]+)/i);
      if (gm) {
        for (const g of gm[1].split(/[,\s]+/).filter(Boolean)) declaredGlobals.add(g);
      }
      i = end === -1 ? code.length : end;
      continue;
    }
    // 块注释
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const comment = end === -1 ? code.slice(i) : code.slice(i, end + 2);
      for (const c of comment) if (c === '\n') line += 1;
      const gm = comment.match(/@globals\s+([A-Za-z0-9_$,\s]+)/i);
      if (gm) {
        for (const g of gm[1].split(/[,\s]+/).filter(Boolean)) declaredGlobals.add(g);
      }
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    // 字符串
    if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      while (i < code.length) {
        if (code[i] === '\n') line += 1;
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === q) { i += 1; break; }
        i += 1;
      }
      tokens.push({ type: 'literal', value: q, line });
      continue;
    }
    // 模板字符串
    if (ch === '`') {
      i += 1;
      scanTemplateChunk();
      continue;
    }
    // 正则字面量
    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      while (i < code.length) {
        const rc = code[i];
        if (rc === '\n') { line += 1; i += 1; break; }
        if (rc === '\\') { i += 2; continue; }
        if (rc === '[') { inClass = true; i += 1; continue; }
        if (rc === ']') { inClass = false; i += 1; continue; }
        if (rc === '/' && !inClass) { i += 1; break; }
        i += 1;
      }
      while (i < code.length && /[a-z]/i.test(code[i])) i += 1;
      tokens.push({ type: 'literal', value: '/re/', line });
      continue;
    }
    // 数字
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      i += 1;
      while (i < code.length && /[0-9a-zA-Z_.]/.test(code[i])) i += 1;
      tokens.push({ type: 'literal', value: '0', line });
      continue;
    }
    // 标识符
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < code.length && /[A-Za-z0-9_$]/.test(code[i])) i += 1;
      tokens.push({ type: 'ident', value: code.slice(start, i), line });
      continue;
    }
    // 模板插值内花括号追踪
    if (ch === '{' && tplBraceStack.length > 0) {
      tplBraceStack[tplBraceStack.length - 1] += 1;
      tokens.push({ type: 'punct', value: '{', line });
      i += 1;
      continue;
    }
    if (ch === '}' && tplBraceStack.length > 0) {
      if (tplBraceStack[tplBraceStack.length - 1] === 0) {
        tplBraceStack.pop();
        tokens.push({ type: 'punct', value: '}$', line });
        i += 1;
        scanTemplateChunk();
        continue;
      }
      tplBraceStack[tplBraceStack.length - 1] -= 1;
      tokens.push({ type: 'punct', value: '}', line });
      i += 1;
      continue;
    }
    // 多字符标点
    const three = code.slice(i, i + 3);
    if (three === '...' || three === '===' || three === '!==' || three === '>>>' || three === '??=' || three === '&&=' || three === '||=') {
      tokens.push({ type: 'punct', value: three, line });
      i += 3;
      continue;
    }
    const two = code.slice(i, i + 2);
    if (['?.', '=>', '++', '--', '&&', '||', '??', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>'].includes(two)) {
      tokens.push({ type: 'punct', value: two, line });
      i += 2;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line });
    i += 1;
  }
  return { tokens, declaredGlobals };
}

function collectJsDeclaredBindings(tokens) {
  const declared = new Set();

  const skipDefaultExpr = (startIdx) => {
    let i = startIdx;
    let p = 0;
    let b = 0;
    let c = 0;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.type === 'punct') {
        if (t.value === '(') p += 1;
        else if (t.value === ')') { if (p === 0 && b === 0 && c === 0) break; p = Math.max(0, p - 1); }
        else if (t.value === '[') b += 1;
        else if (t.value === ']') { if (p === 0 && b === 0 && c === 0) break; b = Math.max(0, b - 1); }
        else if (t.value === '{' || t.value === '${') c += 1;
        else if (t.value === '}' || t.value === '}$') { if (p === 0 && b === 0 && c === 0) break; c = Math.max(0, c - 1); }
        else if ((t.value === ',' || t.value === ';') && p === 0 && b === 0 && c === 0) break;
      }
      if (t.type === 'ident' && (t.value === 'in' || t.value === 'of') && p === 0 && b === 0 && c === 0) break;
      i += 1;
    }
    return i;
  };

  const parsePattern = (idx) => {
    let i = idx;
    if (i >= tokens.length) return i;
    if (tokens[i].type === 'punct' && tokens[i].value === '...') i += 1;
    if (i >= tokens.length) return i;

    const t = tokens[i];
    if (t.type === 'ident' && !JS_KEYWORDS.has(t.value)) {
      declared.add(t.value);
      i += 1;
    } else if (t.type === 'punct' && t.value === '{') {
      i += 1;
      while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === '}')) {
        if (tokens[i].type === 'punct' && tokens[i].value === ',') { i += 1; continue; }
        if (tokens[i].type === 'punct' && tokens[i].value === '...') {
          i = parsePattern(i + 1);
          continue;
        }
        if (tokens[i].type === 'punct' && tokens[i].value === '[') {
          let bd = 1;
          i += 1;
          while (i < tokens.length && bd > 0) {
            if (tokens[i].type === 'punct' && tokens[i].value === '[') bd += 1;
            else if (tokens[i].type === 'punct' && tokens[i].value === ']') bd -= 1;
            i += 1;
          }
          if (tokens[i]?.type === 'punct' && tokens[i].value === ':') {
            i = parsePattern(i + 1);
          }
        } else if ((tokens[i].type === 'ident' || tokens[i].type === 'literal') && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === ':') {
          i = parsePattern(i + 2);
        } else if (tokens[i].type === 'ident' && !JS_KEYWORDS.has(tokens[i].value)) {
          declared.add(tokens[i].value);
          i += 1;
        } else {
          i += 1;
        }
        if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
          i = skipDefaultExpr(i + 1);
        }
      }
      if (tokens[i]?.type === 'punct' && tokens[i].value === '}') i += 1;
    } else if (t.type === 'punct' && t.value === '[') {
      i += 1;
      while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === ']')) {
        if (tokens[i].type === 'punct' && tokens[i].value === ',') { i += 1; continue; }
        i = parsePattern(i);
        if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
          i = skipDefaultExpr(i + 1);
        }
      }
      if (tokens[i]?.type === 'punct' && tokens[i].value === ']') i += 1;
    }
    return i;
  };

  const parseParamList = (openParenIdx) => {
    let i = openParenIdx + 1;
    while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === ')')) {
      if (tokens[i].type === 'punct' && tokens[i].value === ',') { i += 1; continue; }
      const nextI = parsePattern(i);
      i = nextI > i ? nextI : i + 1;
      if (tokens[i]?.type === 'punct' && tokens[i].value === '=') {
        i = skipDefaultExpr(i + 1);
      }
    }
    return i;
  };

  // 建立括号配对表以便反查 (...) =>
  const parenMatch = new Map();
  const parenStack = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'punct' && tokens[i].value === '(') parenStack.push(i);
    else if (tokens[i].type === 'punct' && tokens[i].value === ')' && parenStack.length) {
      const open = parenStack.pop();
      parenMatch.set(open, i);
      parenMatch.set(i, open);
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    // 1. var / let / const
    if (t.type === 'ident' && (t.value === 'var' || t.value === 'let' || t.value === 'const')) {
      let j = i + 1;
      while (j < tokens.length) {
        const nextJ = parsePattern(j);
        j = nextJ;
        if (tokens[j]?.type === 'punct' && tokens[j].value === '=') {
          j = skipDefaultExpr(j + 1);
        }
        if (tokens[j]?.type === 'punct' && tokens[j].value === ',') {
          j += 1;
          continue;
        }
        break;
      }
      continue;
    }
    // 2. function [name](params)
    if (t.type === 'ident' && t.value === 'function') {
      let j = i + 1;
      if (tokens[j]?.type === 'punct' && tokens[j].value === '*') j += 1;
      if (tokens[j]?.type === 'ident' && !JS_KEYWORDS.has(tokens[j].value)) {
        declared.add(tokens[j].value);
        j += 1;
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
        parseParamList(j);
      }
      continue;
    }
    // 3. class [Name]
    if (t.type === 'ident' && t.value === 'class') {
      if (tokens[i + 1]?.type === 'ident' && !JS_KEYWORDS.has(tokens[i + 1].value)) {
        declared.add(tokens[i + 1].value);
      }
      continue;
    }
    // 4. catch (err)
    if (t.type === 'ident' && t.value === 'catch' && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(') {
      parseParamList(i + 1);
      continue;
    }
    // 5. 箭头函数参数：x => 或 (...) =>
    if (t.type === 'punct' && t.value === '=>') {
      const prev = tokens[i - 1];
      if (prev?.type === 'ident' && !JS_KEYWORDS.has(prev.value)) {
        declared.add(prev.value);
      } else if (prev?.type === 'punct' && prev.value === ')' && parenMatch.has(i - 1)) {
        parseParamList(parenMatch.get(i - 1));
      }
      continue;
    }
    // 6. 方法简写 / getter / setter：ident(params) {
    if (
      t.type === 'ident' &&
      !JS_KEYWORDS.has(t.value) &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '(' &&
      parenMatch.has(i + 1)
    ) {
      const closeIdx = parenMatch.get(i + 1);
      if (tokens[closeIdx + 1]?.type === 'punct' && tokens[closeIdx + 1].value === '{') {
        const prev = tokens[i - 1];
        const prevIsMethodPrefix =
          !prev ||
          (prev.type === 'punct' && ['{', '}', ';', ',', '*'].includes(prev.value)) ||
          (prev.type === 'ident' && ['async', 'static', 'get', 'set'].includes(prev.value));
        if (prevIsMethodPrefix) {
          parseParamList(i + 1);
        }
      }
      continue;
    }
    // 7. import 绑定
    if (t.type === 'ident' && t.value === 'import') {
      let j = i + 1;
      if (tokens[j]?.type === 'ident' && !JS_KEYWORDS.has(tokens[j].value)) {
        declared.add(tokens[j].value);
        j += 1;
        if (tokens[j]?.type === 'punct' && tokens[j].value === ',') j += 1;
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === '*' && tokens[j + 1]?.value === 'as' && tokens[j + 2]?.type === 'ident') {
        declared.add(tokens[j + 2].value);
      } else if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
        j += 1;
        while (j < tokens.length && !(tokens[j].type === 'punct' && tokens[j].value === '}')) {
          if (tokens[j].type === 'ident' && tokens[j + 1]?.value === 'as' && tokens[j + 2]?.type === 'ident') {
            declared.add(tokens[j + 2].value);
            j += 3;
          } else if (tokens[j].type === 'ident' && !JS_KEYWORDS.has(tokens[j].value)) {
            declared.add(tokens[j].value);
            j += 1;
          } else {
            j += 1;
          }
        }
      }
    }
  }

  return { declared, parenMatch };
}

function checkJsRuntimeSafety(ctx) {
  const { isHtml, scripts, passes, fails } = ctx;
  if (!isHtml || !scripts || scripts.length === 0) return;

  const syntaxErrors = [];
  const parsedScripts = [];
  const pageDeclared = new Set();
  const pageGlobals = new Set();

  // 1. 语法编译校验 + 收集跨 <script> 共享声明
  for (let idx = 0; idx < scripts.length; idx += 1) {
    const { code, isModule } = scripts[idx];
    try {
      new vm.Script(code, { filename: `inline-script-${idx + 1}.js` });
    } catch (err) {
      const msg = String(err?.message || err);
      if (!(isModule && /(?:import|export)/i.test(msg))) {
        syntaxErrors.push(`脚本 #${idx + 1}: ${msg}`);
      }
    }
    const { tokens, declaredGlobals } = tokenizeJsForScope(code);
    const { declared, parenMatch } = collectJsDeclaredBindings(tokens);
    for (const d of declared) pageDeclared.add(d);
    for (const g of declaredGlobals) pageGlobals.add(g);
    parsedScripts.push({ idx: idx + 1, tokens, parenMatch });
  }

  if (syntaxErrors.length > 0) {
    fails.push(`内联 JS 语法校验失败（页面将直接报错无法运行）：${syntaxErrors.slice(0, 3).join('；')}。`);
    return;
  }

  // 2. 未声明自由标识符静态检查
  const undeclaredHits = new Map();
  for (const ps of parsedScripts) {
    const { tokens, parenMatch } = ps;
    for (let i = 0; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t.type !== 'ident') continue;
      const name = t.value;
      if (JS_KEYWORDS.has(name) || JS_BROWSER_GLOBALS.has(name) || pageDeclared.has(name) || pageGlobals.has(name)) continue;

      const prev = tokens[i - 1];
      const next = tokens[i + 1];

      // 属性访问：obj.foo / obj?.foo
      if (prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.')) continue;
      // typeof foo 安全判空
      if (prev?.type === 'ident' && prev.value === 'typeof') continue;
      // break / continue 标签
      if (prev?.type === 'ident' && (prev.value === 'break' || prev.value === 'continue')) continue;
      // 对象字面量键名或语句标签：{ key: val, key2: val2 } / label: for (...)
      if (next?.type === 'punct' && next.value === ':') {
        const isTernaryBranch = prev?.type === 'punct' && prev.value === '?';
        const isObjKeyOrLabel =
          !isTernaryBranch &&
          (!prev || (prev.type === 'punct' && ['{', ',', ';', '}'].includes(prev.value)));
        if (isObjKeyOrLabel) continue;
      }
      // 类字段 / 对象方法名：foo(a) { ... } 或 class 内 field = val;
      if (next?.type === 'punct' && next.value === '(' && parenMatch.has(i + 1)) {
        const closeIdx = parenMatch.get(i + 1);
        if (tokens[closeIdx + 1]?.type === 'punct' && tokens[closeIdx + 1].value === '{') {
          const prevIsMethodPrefix =
            !prev ||
            (prev.type === 'punct' && ['{', '}', ';', ',', '*'].includes(prev.value)) ||
            (prev.type === 'ident' && ['async', 'static', 'get', 'set'].includes(prev.value));
          if (prevIsMethodPrefix) continue;
        }
      }
      // import { orig as alias } 中的 orig 名称
      if (next?.type === 'ident' && next.value === 'as') continue;

      if (!undeclaredHits.has(name)) undeclaredHits.set(name, `脚本 #${ps.idx} L${t.line}`);
    }
  }

  if (undeclaredHits.size > 0) {
    const summary = [...undeclaredHits.entries()]
      .slice(0, 6)
      .map(([k, loc]) => `${k} (${loc})`)
      .join('、');
    fails.push(
      `内联 JS 检测到 ${undeclaredHits.size} 个未声明自由标识符（运行期将抛 ReferenceError 导致白板崩溃）：${summary}。请补齐声明或修复拼写（外部脚本注入的全局变量可加 /* @globals foo, bar */）。`,
    );
  } else {
    passes.push(`内联 JS 运行期安全静态校验通过（${scripts.length} 段脚本，零语法错误、零未声明自由标识符）`);
  }
}

function extractDescendantIdsFromHtml(cleanHtml, containerId) {
  const openRe = new RegExp(
    `<([a-z][a-z0-9-]*)\\b[^>]*?\\sid\\s*=\\s*(?:"${escapeRegExp(containerId)}"|'${escapeRegExp(containerId)}')[^>]*>`,
    'i',
  );
  const m = openRe.exec(cleanHtml);
  if (!m) return [];
  const tagName = m[1].toLowerCase();
  const startIdx = m.index + m[0].length;
  const tagRe = new RegExp(`<(\\/?)${escapeRegExp(tagName)}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let endIdx = cleanHtml.length;
  let tm;
  while ((tm = tagRe.exec(cleanHtml)) !== null) {
    if (tm[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        endIdx = tm.index;
        break;
      }
    } else if (!/\/\s*>$/.test(tm[0])) {
      depth += 1;
    }
  }
  const inner = cleanHtml.slice(startIdx, endIdx);
  const ids = [];
  for (const im of inner.matchAll(/<[a-z][a-z0-9-]*\b[^>]*?\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const val = (im[1] || im[2] || '').trim();
    if (val) ids.push(val);
  }
  return [...new Set(ids)];
}

function checkDuplicateIds(ctx) {
  const { raw, isHtml, html, js, jsFunctions, passes, fails } = ctx;
  if (!isHtml || /@dup-id-ok/i.test(raw)) return;

  const cleanHtml = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '');

  // 1. 静态 HTML 重复 id 检测
  const idCounts = new Map();
  for (const m of cleanHtml.matchAll(/<[a-z][a-z0-9-]*\b[^>]*?\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const idVal = (m[1] || m[2] || '').trim();
    if (!idVal) continue;
    idCounts.set(idVal, (idCounts.get(idVal) || 0) + 1);
  }
  const staticDups = [...idCounts.entries()].filter(([, cnt]) => cnt >= 2);
  if (staticDups.length > 0) {
    fails.push(
      `静态 HTML 存在重复 id（${staticDups.slice(0, 6).map(([id, c]) => `#${id} (×${c})`).join('、')}）：同一文档内 id 必须全局唯一，请改用 class 或 data-* 属性（确需豁免可加 <!-- @dup-id-ok -->）。`,
    );
  }

  // 2. JS 用 innerHTML / cloneNode(true) 整块复制含 id 的容器（如移动抽屉克隆桌面侧栏反模式）
  const cloneDupHits = [];
  if (js) {
    const cleanJs = stripJsCommentsKeepAnnotations(js);
    const varToElId = new Map();
    for (const vm of cleanJs.matchAll(
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\.(?:getElementById\s*\(\s*['"]([^'"]+)['"]\s*\)|querySelector\s*\(\s*['"]#([A-Za-z_][\w-]*)['"]\s*\))/g,
    )) {
      const idRef = vm[2] || vm[3];
      if (vm[1] && idRef) varToElId.set(vm[1], idRef);
    }

    const resolveSrcId = (expr) => {
      const e = expr.trim();
      const getByIdM = e.match(/^document\.getElementById\s*\(\s*['"]([^'"]+)['"]\s*\)$/);
      if (getByIdM) return getByIdM[1];
      const qsM = e.match(/^document\.querySelector\s*\(\s*['"]#([A-Za-z_][\w-]*)['"]\s*\)$/);
      if (qsM) return qsM[1];
      if (varToElId.has(e)) return varToElId.get(e);
      return null;
    };

    const scopes = jsFunctions.length > 0 ? jsFunctions : [{ name: '<script>', body: cleanJs }];
    for (const fn of scopes) {
      if (/@dup-id-ok/i.test(fn.body)) continue;
      const stripsAllIds =
        /querySelectorAll\s*\(\s*['"]\[id\]['"]\s*\)/.test(fn.body) &&
        /removeAttribute\s*\(\s*['"]id['"]\s*\)/.test(fn.body);

      // 形式 A：target.innerHTML = source.innerHTML（未做 id= 替换清理）
      for (const m of fn.body.matchAll(
        /([A-Za-z_$][\w$.()'"#]*)\s*\.\s*innerHTML\s*=\s*(document\.(?:getElementById|querySelector)\s*\([^)]+\)|[A-Za-z_$][\w$]*)\s*\.\s*innerHTML(?!\s*\.\s*replace\s*\([^)]*\bid\b)/g,
      )) {
        const targetId = resolveSrcId(m[1]);
        const srcId = resolveSrcId(m[2]);
        if (!srcId || (targetId && targetId === srcId)) continue;
        const descIds = extractDescendantIdsFromHtml(cleanHtml, srcId);
        if (descIds.length > 0) {
          cloneDupHits.push(
            `${fn.name}() 将 #${srcId}.innerHTML 直接复制导致重复 id（${descIds.slice(0, 3).map((x) => `#${x}`).join('、')}）`,
          );
        }
      }

      // 形式 B：clone = source.cloneNode(true) 后注入 DOM 但未剥离全部 [id]
      if (!stripsAllIds) {
        for (const cm of fn.body.matchAll(
          /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(document\.(?:getElementById|querySelector)\s*\([^)]+\)|[A-Za-z_$][\w$]*)\s*\.\s*cloneNode\s*\(\s*true\s*\)/g,
        )) {
          const cloneVar = cm[1];
          const srcId = resolveSrcId(cm[2]);
          if (!srcId) continue;
          const descIds = extractDescendantIdsFromHtml(cleanHtml, srcId);
          if (descIds.length === 0) continue;
          const cEsc = escapeRegExp(cloneVar);
          const injectsClone = new RegExp(
            `(?:innerHTML\\s*=\\s*${cEsc}\\s*\\.\\s*innerHTML|(?:appendChild|append|replaceChildren|prepend)\\s*\\(\\s*${cEsc}\\s*\\))`,
          ).test(fn.body);
          if (injectsClone) {
            cloneDupHits.push(
              `${fn.name}() 用 cloneNode(true) 整块复制 #${srcId} 且未剥离后代 [id]（含 ${descIds.slice(0, 3).map((x) => `#${x}`).join('、')}）`,
            );
          }
        }
      }
    }
  }

  if (cloneDupHits.length > 0) {
    fails.push(
      `JS 克隆含 id 容器将产生运行期重复 id（${[...new Set(cloneDupHits)].slice(0, 3).join('；')}）：请改用 data-* 属性做事件委托渲染，或在克隆写入前统一执行 querySelectorAll('[id]').forEach(el => el.removeAttribute('id'))（确需豁免可加 /* @dup-id-ok */）。`,
    );
  }
  if (staticDups.length === 0 && cloneDupHits.length === 0) {
    passes.push('DOM id 唯一性校验通过（无静态重复 id 及侧栏 innerHTML 克隆重复 id）');
  }
}

function checkAestheticSmells(ctx) {
  const { raw, isHtml, css, blocks, html, js, jsFunctions, passes, warns } = ctx;

  // 22. 过度滥用 font-weight: 700 / bold 检测
  if (!/@weight-700-ok/i.test(css)) {
    let heavyWeightCount = 0;
    let refinedWeightCount = 0;
    for (const blk of blocks) {
      if (/^@font-face\b/i.test(stripCssComments(blk.selector).trim())) continue;
      if (blk.context.some((c) => /^@font-face\b/i.test(c))) continue;
      const fw = getDeclMap(blk).get('font-weight');
      if (!fw || /@weight-700-ok/i.test(fw.raw)) continue;
      const val = fw.val.replace(/\s*!important\s*$/i, '').trim().toLowerCase();
      if (/^(?:700|800|900|bold)$/.test(val)) heavyWeightCount += 1;
      else if (/^(?:500|600)$/.test(val)) refinedWeightCount += 1;
    }
    if ((heavyWeightCount >= 6) || (heavyWeightCount >= 4 && heavyWeightCount * 2 >= refinedWeightCount)) {
      warns.push(
        `检测到过度滥用 font-weight: 700/bold（700+ 共 ${heavyWeightCount} 处，500/600 共 ${refinedWeightCount} 处）：建议收敛为 400（正文/元信息）/ 500（按钮/标签/列表标题）/ 600（主标题与核心大数字）三档字重纪律（特殊排版需求可加 /* @weight-700-ok */）。`,
      );
    } else if (heavyWeightCount + refinedWeightCount >= 3) {
      passes.push(`字重克制良好（500/600 共 ${refinedWeightCount} 处，700+ 共 ${heavyWeightCount} 处）`);
    }
  }

  // 23. 无意义 radial-gradient 点阵背景套壳检测
  if (!/@dot-grid-ok/i.test(css)) {
    const dotGridHits = [];
    for (const blk of blocks) {
      const dm = getDeclMap(blk);
      const bgImg = `${dm.get('background-image')?.val || ''} ${dm.get('background')?.val || ''}`;
      const bgSize = `${dm.get('background-size')?.val || ''} ${dm.get('background')?.val || ''}`;
      const hasDotRadial = /radial-gradient\s*\((?:[^()]|\([^()]*\))*\b(?:0?\.\d+|1(?:\.\d+)?|2)px\s*,\s*transparent/i.test(bgImg);
      const hasRepeatingGridSize = /\b(?:1[6-9]|2[0-9]|3[0-6])px\s+(?:1[6-9]|2[0-9]|3[0-6])px\b/i.test(bgSize);
      if (hasDotRadial && hasRepeatingGridSize) {
        dotGridHits.push(stripCssComments(blk.selector).trim() || 'rule');
      }
    }
    if (dotGridHits.length > 0) {
      warns.push(
        `检测到重复点阵底纹背景（${[...new Set(dotGridHits)].slice(0, 3).join('；')} 使用 radial-gradient + 20–32px 点阵）：请避免将点阵灰底当作默认后台套壳，优先选用纯净画布与发丝线秩序（Linear / Vercel / Rams 原型；确属阅读/制图桌面语境可加 /* @dot-grid-ok */）。`,
      );
    }
  }

  // 24. 列表卡片内「贴纸轰炸」（单条记录堆叠过量带边框圆角徽章/药丸）检测
  if (isHtml && !/@pill-budget-ok/i.test(css) && !/@pill-budget-ok/i.test(js)) {
    const borderedPillClasses = new Set();
    for (const blk of blocks) {
      const dm = getDeclMap(blk);
      const hasBorder =
        (dm.has('border') && !/^(?:none|0)(?:\s*!important)?$/i.test(dm.get('border').val)) ||
        (dm.has('border-width') && !/^0/.test(dm.get('border-width').val));
      const hasRadius = dm.has('border-radius') && !/^0(?:px|rem|em|%)?(?:\s*!important)?$/i.test(dm.get('border-radius').val);
      const isClickableBtn = /^pointer\b/i.test(dm.get('cursor')?.val || '');
      if (!hasBorder || !hasRadius || isClickableBtn) continue;
      const sel = stripCssComments(blk.selector).trim();
      for (const s of splitSelectorList(sel)) {
        if (/::(?:before|after)\b/i.test(s)) continue;
        for (const cm of s.matchAll(/\.([\w-]*(?:badge|pill|tag)[\w-]*)/gi)) {
          borderedPillClasses.add(cm[1]);
        }
      }
    }

    if (borderedPillClasses.size > 0) {
      const pillList = [...borderedPillClasses];
      const pillAlt = pillList.map(escapeRegExp).join('|');
      const stickerBombHits = [];

      // 检查 JS 列表项渲染函数
      if (js) {
        const fns = jsFunctions;
        for (const fn of fns) {
          if (/@pill-budget-ok/i.test(fn.body)) continue;
          const isListItemRenderer =
            /(?:createElement\s*\(\s*['"]li['"]|<li\b|[\w-]+-(?:card|row|item)\b)/i.test(fn.body) &&
            /(?:forEach|map\s*\(|for\s*\()/i.test(fn.body);
          if (!isListItemRenderer) continue;

          const classAssignMatches = [
            ...fn.body.matchAll(
              new RegExp(`(?:className\\s*=|class\\s*=\\s*['"]|classList\\.add\\s*\\()[^;\\n>]*\\b(?:${pillAlt})\\b`, 'g'),
            ),
          ];
          const hasLoopPills = new RegExp(
            `(?:forEach|map)\\s*\\([^{]*\\{[^{}]{0,320}\\b(?:${pillAlt})\\b`,
          ).test(fn.body);
          if (classAssignMatches.length >= 3 || (hasLoopPills && classAssignMatches.length >= 2)) {
            stickerBombHits.push(`${fn.name}() (${classAssignMatches.length} 处徽章/药丸)`);
          }
        }
      }

      // 检查静态 HTML <li> 项
      for (const lm of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const pillTags = [
          ...lm[1].matchAll(new RegExp(`<[^>]+\\bclass\\s*=\\s*["'][^"']*\\b(?:${pillAlt})\\b[^"']*["']`, 'gi')),
        ];
        if (pillTags.length >= 3) {
          stickerBombHits.push(`静态 <li> 含 ${pillTags.length} 个带边框徽章/药丸`);
          break;
        }
      }

      if (stickerBombHits.length > 0) {
        warns.push(
          `检测到列表项内堆叠过量带边框圆角徽章/药丸（${[...new Set(stickerBombHits)].slice(0, 3).join('；')}）：违反单条「贴纸预算 ≤ 1」原则，建议状态改用「6px 实心圆点 + 纯文字」，方法/路径/区域/渠道/版本等元信息改为无框等宽文本（特殊需求可加 /* @pill-budget-ok */）。`,
        );
      }
    }
  }

  // 25. 「简笔画四方框 SVG 流程图」检测（禁止 3–4 个大圆角矩形盒子 + 箭头充当视觉锚点）
  if (isHtml && !/@svg-box-ok/i.test(raw)) {
    const toyFlowHits = [];
    for (const sm of html.matchAll(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi)) {
      const attrs = sm[1];
      const inner = sm[2];
      const vbMatch = attrs.match(/viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
      if (vbMatch && Number.parseFloat(vbMatch[1]) < 400) continue;

      let bigRoundedBoxes = 0;
      for (const rm of inner.matchAll(/<rect\b([^>]*)>/gi)) {
        const ra = rm[1];
        const w = Number.parseFloat(ra.match(/\bwidth=["']?([\d.]+)/i)?.[1] || '0');
        const h = Number.parseFloat(ra.match(/\bheight=["']?([\d.]+)/i)?.[1] || '0');
        const rx = Number.parseFloat(ra.match(/\brx=["']?([\d.]+)/i)?.[1] || '0');
        if (w >= 80 && h >= 36 && rx >= 4) bigRoundedBoxes += 1;
      }
      const hasConnectors = /<(?:path|line)\b/i.test(inner);
      const textCount = (inner.match(/<text\b/gi) || []).length;
      if (bigRoundedBoxes >= 3 && hasConnectors && textCount >= 6) {
        const idM = attrs.match(/\bid=["']([^"']+)["']/i);
        const clsM = attrs.match(/\bclass=["']([^"']+)["']/i);
        const tag = idM ? `#${idM[1]}` : (clsM ? `.${clsM[1].trim().split(/\s+/)[0]}` : '<svg>');
        toyFlowHits.push(`${tag} (${bigRoundedBoxes} 个大圆角方框)`);
      }
    }
    if (toyFlowHits.length > 0) {
      warns.push(
        `检测到简笔画方框式 SVG 流程图（${toyFlowHits.slice(0, 3).join('；')}）：禁止用 PPT 盒子箭头图充当视觉锚点，内联 SVG 应仅用于真实定量数据可视化（精确比例分段容量条、刻度标尺、瀑布流甘特条或热力矩阵等 1px 精密图形；确需拓扑框图可加 <!-- @svg-box-ok -->）。`,
      );
    }
  }
}

const UI_CHECKS = [
  checkJsRuntimeSafety,
  checkDuplicateIds,
  checkTypographyAndCoreMotion,
  checkA11yScrollAndEmoji,
  checkDarkThemeAndTokens,
  checkInlineAndResponsive,
  checkInteractionStability,
  checkAestheticSmells,
];

export function lintUiSource(raw, filePath = '', { strictNoOvershoot = false } = {}) {
  const { isHtml, css, html, js, scripts } = extractParts(raw, filePath);
  const ctx = {
    file: filePath,
    raw,
    isHtml,
    css,
    cleanCss: stripCssComments(css),
    html,
    js,
    scripts,
    blocks: parseRuleBlocks(css),
    inputHandlers: isHtml && js ? extractInputEventHandlers(js) : [],
    jsFunctions: isHtml && js ? extractJsFunctionBodies(js) : [],
    strictNoOvershoot,
    passes: [],
    warns: [],
    fails: [],
  };
  for (const runCheck of UI_CHECKS) runCheck(ctx);
  return { passes: ctx.passes, warns: ctx.warns, fails: ctx.fails };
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
  const { passes, warns, fails } = lintUiSource(raw, file, { strictNoOvershoot });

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
