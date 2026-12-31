#!/usr/bin/env node
/**
 * contrast.mjs — 团队通用 WCAG 2.x 双层对比度离线验收脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node scripts/contrast.mjs <file.html|file.css> [--preset projection|slide-projector|screen] [--min 4.5] [--non-text-min 3.0] [--strict-borders]
 *   node scripts/contrast.mjs --fg "#524B42" --bg "#FDFCF8" [--preset projection|screen] [--min 4.5]
 *   node scripts/contrast.mjs --non-text --fg "#8C7F6B" --bg "#FDFCF8"
 *   node scripts/contrast.mjs --config pairs.json [--preset projection|screen]
 *
 * 预设说明（--preset）：
 *   projection / slide-projector  投屏/演示默认门禁：文字 >= 5.5:1，非文字 >= 3.0:1；
 *                                 通过但处于 5.5:1–7.0:1 区间的文字对额外输出 [建议] 亮室抗洗白提示（不阻塞退出码）
 *   screen                        屏显/阅读默认门禁：文字 >= 4.5:1，非文字 >= 3.0:1
 *   （显式传入 --min / --non-text-min 时优先采用显式值）
 *
 * 分级边框门禁（默认开启，可用 --strict-borders 收紧）：
 *   --border-strong / --input-border / --accent-indicator / --focus-ring 低于非文字底线（3.0:1）一律硬失败 [失败]；
 *   已落底次级控件静息边框 --border-control 在 1.4:1–3.0:1 区间输出非阻塞 [建议]（< 1.4:1 或加 --strict-borders 时硬失败）。
 *
 * 支持在 CSS 注释中显式声明自定义检查对（默认与自动发现合并去重；如需仅测显式清单可加 /* @contrast-only *\/）：
 *   /* @contrast --ink / --surface *\/
 *   /* @contrast --border-control / --surface 3.0 *\/
 *   /* @contrast-only *\/
 *
 * 若未写 @contrast-only，脚本会自动识别团队常用语义变量（--ink/--surface/--accent/--accent-indicator/--border-strong 等）
 * 及 Apple HIG 变量，并分别校验浅色与暗色两套主题。
 *
 * 任何一项未达标时退出码为 1，可直接接入 CI 或本地提交前验收。
 * （WCAG 相对亮度与 Alpha 混合算法参考 dickwu/apple-design-skill，MIT License）
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ---------- 预设定义 ----------

export const CONTRAST_PRESETS = {
  projection: {
    name: 'projection',
    label: '投影模式 (projection)',
    min: 5.5,
    nonTextMin: 3.0,
    advisoryTextTarget: 7.0,
  },
  'slide-projector': {
    name: 'slide-projector',
    label: '投影模式 (slide-projector)',
    min: 5.5,
    nonTextMin: 3.0,
    advisoryTextTarget: 7.0,
  },
  screen: {
    name: 'screen',
    label: '屏显模式 (screen)',
    min: 4.5,
    nonTextMin: 3.0,
    advisoryTextTarget: null,
  },
  'slide-screen': {
    name: 'slide-screen',
    label: '屏显模式 (slide-screen)',
    min: 4.5,
    nonTextMin: 3.0,
    advisoryTextTarget: null,
  },
};

// ---------- 颜色解析与 WCAG 计算 ----------

export function parseColor(input) {
  const s = String(input).trim().toLowerCase();
  if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  let m = s.match(/^#([0-9a-f]{3})$/);
  if (m) {
    const [r, g, b] = [...m[1]].map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  m = s.match(/^#([0-9a-f]{4})$/);
  if (m) {
    const [r, g, b, aHex] = [...m[1]].map((c) => parseInt(c + c, 16));
    return { r, g, b, a: aHex / 255 };
  }
  m = s.match(/^#([0-9a-f]{6})$/);
  if (m) {
    const v = parseInt(m[1], 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255, a: 1 };
  }
  m = s.match(/^#([0-9a-f]{8})$/);
  if (m) {
    const v = parseInt(m[1], 16);
    return {
      r: (v >>> 24) & 255,
      g: (v >>> 16) & 255,
      b: (v >>> 8) & 255,
      a: (v & 255) / 255,
    };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+%?)\s*)?\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  return null;
}

export function composite(fg, bg = { r: 255, g: 255, b: 255, a: 1 }) {
  const a = fg.a;
  return {
    r: a * fg.r + (1 - a) * bg.r,
    g: a * fg.g + (1 - a) * bg.g,
    b: a * fg.b + (1 - a) * bg.b,
    a: 1,
  };
}

function channel(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function luminance(c) {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// ---------- CSS 提取与变量解析 ----------

export function extractCss(source, filePath = '') {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.css')) return source;
  if (lower.endsWith('.html') || lower.endsWith('.htm') || /<style\b[^>]*>[\s\S]*?<\/style>/i.test(source)) {
    const blocks = [];
    for (const m of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      blocks.push(m[1]);
    }
    if (blocks.length > 0) return blocks.join('\n');
  }
  return source;
}

export function readBlocks(css) {
  const stack = [];
  const out = [];
  let buf = '';
  let inQuote = '';
  for (let idx = 0; idx < css.length; idx += 1) {
    const ch = css[idx];
    if (inQuote) {
      buf += ch;
      if (ch === '\\' && idx + 1 < css.length) {
        idx += 1;
        buf += css[idx];
      } else if (ch === inQuote) {
        inQuote = '';
      }
      continue;
    }
    if (ch === '/' && css[idx + 1] === '*') {
      const end = css.indexOf('*/', idx + 2);
      if (end === -1) break;
      idx = end + 1;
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
        const decls = {};
        for (const d of frame.decls) {
          const i = d.indexOf(':');
          if (i > 0) decls[d.slice(0, i).trim()] = d.slice(i + 1).trim();
        }
        out.push({
          context: stack.map((f) => f.prelude.replace(/\s+/g, ' ')),
          selector: frame.prelude.replace(/\s+/g, ' '),
          decls,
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

function isPlainRootSelector(sel) {
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (/[\s>+~]/.test(stripBracketsAndParens(trimmed))) return false;
  return /^(?::root|html)(?:\.light|\[data-theme=["']?light["']?\]|:not\(\[data-theme=["']?dark["']?\]\))?$/i.test(trimmed);
}

function isManualDarkSelector(sel) {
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

export function themeVars(css) {
  const light = {};
  const dark = {};
  for (const b of readBlocks(css)) {
    const selectors = splitSelectorList(b.selector);
    const isPlainRoot = b.context.length === 0 && selectors.some((s) => isPlainRootSelector(s));
    if (isPlainRoot) {
      for (const [k, v] of Object.entries(b.decls)) {
        if (k.startsWith('--')) light[k] = v;
      }
    }
    const inDarkMedia = b.context.some((c) => /prefers-color-scheme\s*:\s*dark/i.test(c));
    const isManualDark = b.context.length === 0 && selectors.some((s) => isManualDarkSelector(s));
    const isMediaDarkRoot = inDarkMedia && selectors.some((s) => isMediaDarkRootSelector(s));
    if (isManualDark || isMediaDarkRoot) {
      for (const [k, v] of Object.entries(b.decls)) {
        if (k.startsWith('--')) dark[k] = v;
      }
    }
  }
  const hasDark = Object.keys(dark).length > 0;
  return { light, dark: hasDark ? { ...light, ...dark } : null };
}

export function resolveColor(tokenOrHex, vars, depth = 0) {
  if (!tokenOrHex || depth > 8) return null;
  const val = String(tokenOrHex).trim().replace(/\s*!important\s*$/i, '').trim();
  if (!val) return null;
  if (val.startsWith('--')) {
    if (!vars[val]) return null;
    return resolveColor(vars[val], vars, depth + 1);
  }
  if (/^var\(/i.test(val) && val.endsWith(')')) {
    let paren = 0;
    let closesAtEnd = false;
    let commaIdx = -1;
    for (let i = 3; i < val.length; i += 1) {
      const ch = val[i];
      if (ch === '(') paren += 1;
      else if (ch === ')') {
        paren -= 1;
        if (paren === 0) {
          closesAtEnd = i === val.length - 1;
          break;
        }
      } else if (ch === ',' && paren === 1 && commaIdx === -1) {
        commaIdx = i;
      }
    }
    if (closesAtEnd) {
      const varName = (commaIdx === -1 ? val.slice(4, -1) : val.slice(4, commaIdx)).trim();
      const fallback = commaIdx === -1 ? null : val.slice(commaIdx + 1, -1).trim();
      if (/^--[\w-]+$/.test(varName)) {
        if (vars[varName]) {
          const resolved = resolveColor(vars[varName], vars, depth + 1);
          if (resolved) return resolved;
        }
        return fallback ? resolveColor(fallback, vars, depth + 1) : null;
      }
    }
  }
  return parseColor(val);
}

export function hasContrastOnly(css) {
  return /\/\*\s*@contrast-only\b[\s\S]*?\*\//i.test(css);
}

// 从 CSS 注释 /* @contrast --fg / --bg [min] [说明] */ 提取显式配对
export function parseAnnotations(css) {
  const list = [];
  for (const m of css.matchAll(/\/\*\s*@contrast\s+([^\s/*]+)\s*(?:\/|on)\s*([^\s/*]+)(?:\s+([\d.]+))?(?:\s+([^*]+?))?\s*\*\//gi)) {
    list.push({
      fgRef: m[1].trim(),
      bgRef: m[2].trim(),
      min: m[3] ? parseFloat(m[3]) : null,
      label: m[4]?.trim() || `${m[1].trim()} / ${m[2].trim()}`,
    });
  }
  return list;
}

export function detectSolidStatusLightTextPairs(rawSource, css, vars, textMin) {
  const pairs = [];
  const seen = new Set();
  const addPair = (fgRef, bgRef, tag) => {
    const key = `${fgRef.toLowerCase()}=>${bgRef.toLowerCase()}`;
    if (seen.has(key)) return;
    if (!resolveColor(fgRef, vars) || !resolveColor(bgRef, vars)) return;
    seen.add(key);
    pairs.push({
      label: `实心状态色配浅字(${tag}) ${fgRef} / ${bgRef}`,
      fgRef,
      bgRef,
      min: textMin,
      nonText: false,
    });
  };

  const STATUS_BG_RE = /var\(\s*(--(?:success|ok|warn|warning|danger|error))\s*(?:,[^)]*)?\)/i;
  const LIGHT_FG_RE = /^(?:white|#fff(?:fff)?|var\(\s*(--(?:accent-on|accent-fg))\s*(?:,[^)]*)?\))(?:\s*!important)?$/i;

  // 1) CSS 规则块内同块组合：background: var(--success) + color: #fff / var(--accent-on)
  for (const blk of readBlocks(css)) {
    const bgVal = blk.decls['background-color'] || blk.decls.background || '';
    const fgVal = blk.decls.color || '';
    if (!bgVal || !fgVal) continue;
    const bgM = bgVal.match(STATUS_BG_RE);
    const fgM = fgVal.trim().match(LIGHT_FG_RE);
    if (bgM && fgM) {
      addPair(fgM[1] || '#ffffff', bgM[1], 'CSS');
    }
  }

  // 2) HTML/SVG 静态或 JS 动态注入：实心状态 fill/bg 配白字 / --accent-on 文本
  const nonCss = String(rawSource || '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  if (nonCss) {
    // 2a) SVG 静态同 <g> 内 <rect fill="var(--success)"> + <text fill="var(--accent-on)|#fff">
    for (const gm of nonCss.matchAll(/<g\b[^>]*>[\s\S]{0,600}?<\/g>/gi)) {
      const seg = gm[0];
      if (!/<text\b/i.test(seg)) continue;
      const bgM = seg.match(/<(?:rect|circle|path|polygon)\b[^>]*\bfill\s*=\s*["']\s*var\(\s*(--(?:success|ok|warn|warning|danger|error))\b/i);
      const fgM = seg.match(/<text\b[^>]*\bfill\s*=\s*["']\s*(white|#fff(?:fff)?|var\(\s*(--(?:accent-on|accent-fg))\b)/i);
      if (bgM && fgM) {
        addPair(fgM[2] || '#ffffff', bgM[1], 'SVG');
      }
    }

    // 2b) <script> 内同条件分支/渲染块将 var(--success/--warn/--danger) 与 var(--accent-on)/#fff 配套用于文本或 SVG
    for (const sm of nonCss.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      const js = sm[1];
      for (const m of js.matchAll(/['"`]var\(\s*(--(?:success|ok|warn|warning|danger|error))\s*\)['"`]/gi)) {
        const idx = m.index ?? 0;
        const win = js.slice(Math.max(0, idx - 120), Math.min(js.length, idx + 480));
        const hasTextTarget = /<text\b|txt\.setAttribute\s*\(\s*['"]fill['"]|textContent|color\s*:/i.test(win);
        if (!hasTextTarget) continue;
        const fgM = win.match(/['"`](?:(white|#fff(?:fff)?)|var\(\s*(--(?:accent-on|accent-fg))\s*\))['"`]/i);
        if (fgM) {
          addPair(fgM[2] || '#ffffff', m[1], 'JS/SVG');
        }
      }
    }
  }

  return pairs;
}

// 自动推断常见团队语义色对 + 控件边框/指示器非文字对 + 兼容 Apple 变量
export function autoDiscoverPairs(vars, textMin, nonTextMin) {
  const pairs = [];
  const add = (label, fgRef, bgRef, min, nonText = false, extra = {}) => {
    if (resolveColor(fgRef, vars) && resolveColor(bgRef, vars)) {
      pairs.push({ label, fgRef, bgRef, min, nonText, ...extra });
    }
  };

  // 1) 团队通用语义色板（含 Slides 语义变量）
  const inks = ['--ink', '--text', '--fg', '--text-primary', '--slide-ink', '--slide-fg'].filter((k) => vars[k]);
  const ink2s = ['--ink-2', '--text-2', '--text-secondary', '--muted', '--slide-ink-2', '--slide-muted'].filter((k) => vars[k]);
  const surfaces = [
    '--surface',
    '--card',
    '--bg',
    '--canvas',
    '--rail-bg',
    '--surface-soft',
    '--slide-surface',
    '--slide-canvas',
    '--slide-bg',
  ].filter((k) => vars[k]);

  for (const fg of inks) {
    for (const bg of surfaces) add(`主文字 ${fg} / ${bg}`, fg, bg, textMin, false);
  }
  for (const fg of ink2s) {
    for (const bg of surfaces) add(`次文字 ${fg} / ${bg}`, fg, bg, textMin, false);
  }

  add('主按钮文字 --accent-fg / --accent', '--accent-fg', '--accent', textMin, false);
  add('强调反色文字 --accent-on / --accent', '--accent-on', '--accent', textMin, false);
  add('强调前景色 --accent-ink / --accent-soft', '--accent-ink', '--accent-soft', textMin, false);
  add('强调前景色 --accent-ink / --surface', '--accent-ink', '--surface', textMin, false);
  add('强调前景色 --accent-ink / --canvas', '--accent-ink', '--canvas', textMin, false);
  add('强调前景色 --slide-accent-fg / --slide-accent', '--slide-accent-fg', '--slide-accent', textMin, false);
  add('强调反色文字 --slide-accent-on / --slide-accent', '--slide-accent-on', '--slide-accent', textMin, false);
  add('强调前景色 --slide-accent-ink / --slide-surface', '--slide-accent-ink', '--slide-surface', textMin, false);
  add('强调前景色 --slide-accent-ink / --slide-canvas', '--slide-accent-ink', '--slide-canvas', textMin, false);
  add('高亮标注 --mark-ink / --mark-bg', '--mark-ink', '--mark-bg', textMin, false);
  if (vars['--code-bg']) {
    if (vars['--code-ink']) {
      add('代码文字 --code-ink / --code-bg', '--code-ink', '--code-bg', textMin, false);
    } else if (vars['--ink']) {
      add('代码文字 --ink / --code-bg', '--ink', '--code-bg', textMin, false);
    }
  }
  add('成功态 --ok-ink / --ok-soft', '--ok-ink', '--ok-soft', textMin, false);
  add('成功态 --success-ink / --success-soft', '--success-ink', '--success-soft', textMin, false);
  add('警示态 --warn-ink / --warn-soft', '--warn-ink', '--warn-soft', textMin, false);
  add('警示态 --warning-ink / --warning-soft', '--warning-ink', '--warning-soft', textMin, false);
  add('错误态 --danger-ink / --danger-soft', '--danger-ink', '--danger-soft', textMin, false);
  add('错误态 --error-ink / --error-soft', '--error-ink', '--error-soft', textMin, false);
  add('浮层提示 --tooltip-fg / --tooltip-bg', '--tooltip-fg', '--tooltip-bg', textMin, false);

  // 非文字 UI 控件边界 / 指示器 / 焦点环 / 演示图形框线（WCAG 1.4.11 >= 3:1）
  const ctrlBorders = [
    '--border-control',
    '--border-strong',
    '--input-border',
    '--slide-border',
    '--slide-border-strong',
  ].filter((k) => vars[k]);
  const ctrlSurfaces = [
    '--surface',
    '--bg',
    '--canvas',
    '--card',
    '--rail-bg',
    '--surface-soft',
    '--slide-surface',
    '--slide-canvas',
    '--slide-bg',
  ].filter((k) => vars[k]);
  for (const b of ctrlBorders) {
    const extra = b === '--border-control' ? { softBorder: true, softMin: 1.4 } : {};
    for (const bg of ctrlSurfaces) {
      add(`控件边框(非文字) ${b} / ${bg}`, b, bg, nonTextMin, true, extra);
    }
  }

  const indicators = [
    { key: '--accent-indicator', desc: '强调指示器(非文字)' },
    { key: '--focus-ring', desc: '焦点环(非文字)' },
  ].filter((item) => vars[item.key]);
  for (const ind of indicators) {
    for (const bg of ctrlSurfaces) {
      add(`${ind.desc} ${ind.key} / ${bg}`, ind.key, bg, nonTextMin, true);
    }
  }

  // 2) 兼容 Apple HIG 变量名
  if (pairs.length === 0 && vars['--bg-grouped'] && vars['--label']) {
    add('主文字 --label / --bg-grouped', '--label', '--bg-grouped', textMin, false);
    add('次文字 --label-2 / --bg-cell', '--label-2', '--bg-cell', textMin, false);
    add('次文字 --label-2 / --bg-grouped', '--label-2', '--bg-grouped', textMin, false);
    add('占位文字 --placeholder / --bg-grouped', '--placeholder', '--bg-grouped', textMin, false);
    add('主按钮白字 #ffffff / --accent-fill', '#ffffff', '--accent-fill', textMin, false);
    add('强调文字 --accent-text / --bg-cell', '--accent-text', '--bg-cell', textMin, false);
  }

  return pairs;
}

function resolveEffectiveCanvas(vars, bgRef, canvasFallback) {
  if (vars && typeof vars === 'object') {
    const candidates = ['--canvas', '--bg', '--surface', '--slide-canvas', '--slide-bg', '--slide-surface'];
    for (const key of candidates) {
      if (key === bgRef || !vars[key]) continue;
      const c = resolveColor(vars[key], vars);
      if (c && c.a >= 1) return c;
    }
    for (const key of candidates) {
      if (key === bgRef || !vars[key]) continue;
      const c = resolveColor(vars[key], vars);
      if (c) return composite(c, canvasFallback);
    }
  }
  return canvasFallback;
}

export function evaluatePair(label, fgRef, bgRef, min, vars, canvasFallback, nonText = false, options = {}) {
  const bgRaw = resolveColor(bgRef, vars);
  const fgRaw = resolveColor(fgRef, vars);
  if (!bgRaw || !fgRaw) {
    return { ok: false, missing: true, label, fgRef, bgRef, min, nonText, softAdvisory: false };
  }
  const effectiveCanvas = resolveEffectiveCanvas(vars, bgRef, canvasFallback);
  const bg = bgRaw.a < 1 ? composite(bgRaw, effectiveCanvas) : bgRaw;
  const fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
  const ratio = contrastRatio(fg, bg);
  const ok = ratio >= min;
  const softMin = options.softMin ?? 1.4;
  const softAdvisory = Boolean(!ok && options.softBorder && !options.strictBorders && ratio >= softMin);
  const fgDisplay = fgRef.startsWith('--') ? `${fgRef}(${vars[fgRef]})` : fgRef;
  const bgDisplay = bgRef.startsWith('--') ? `${bgRef}(${vars[bgRef]})` : bgRef;
  return { ok, ratio, min, label, fgDisplay, bgDisplay, nonText, softAdvisory, softMin };
}

function isProjectionAdvisory(res, advisoryTextTarget) {
  return Boolean(
    res &&
      !res.missing &&
      res.ok &&
      !res.nonText &&
      advisoryTextTarget &&
      res.ratio >= 5.5 &&
      Number(res.ratio.toFixed(2)) < advisoryTextTarget,
  );
}

function printResult(res, advisoryTextTarget = null) {
  if (res.missing) {
    console.log(`  [缺失] ${res.label}（找不到有效颜色：${res.fgRef} / ${res.bgRef}）`);
    return;
  }
  if (res.softAdvisory) {
    console.log(
      `  [建议] ${res.ratio.toFixed(2).padStart(5)}:1  (静息 >= ${(res.softMin ?? 1.4).toFixed(1)}:1，严格 >= ${res.min.toFixed(1)}:1)  ${res.label}  [${res.fgDisplay} on ${res.bgDisplay}]  （如需硬拦截请加 --strict-borders）`,
    );
    return;
  }
  const tag = res.ok ? '通过' : '失败';
  console.log(
    `  [${tag}] ${res.ratio.toFixed(2).padStart(5)}:1  (要求 >= ${res.min.toFixed(1)}:1)  ${res.label}  [${res.fgDisplay} on ${res.bgDisplay}]`,
  );
  if (isProjectionAdvisory(res, advisoryTextTarget)) {
    console.log(
      `    [建议] ${res.label} 当前对比度 ${res.ratio.toFixed(2)}:1 处于亮室投影边缘区（5.5:1–7.0:1），亮室投屏建议 >= ${advisoryTextTarget.toFixed(1)}:1 以抗环境光洗白`,
    );
  }
}

function mergePairs(autoPairs, explicitPairs, contrastOnly) {
  if (contrastOnly) return explicitPairs;
  if (explicitPairs.length === 0) return autoPairs;
  const merged = [...autoPairs];
  const indexByKey = new Map();
  for (let i = 0; i < merged.length; i += 1) {
    const key = `${merged[i].fgRef.trim().toLowerCase()}=>${merged[i].bgRef.trim().toLowerCase()}`;
    indexByKey.set(key, i);
  }
  for (const exp of explicitPairs) {
    const key = `${exp.fgRef.trim().toLowerCase()}=>${exp.bgRef.trim().toLowerCase()}`;
    if (indexByKey.has(key)) {
      merged[indexByKey.get(key)] = exp;
    } else {
      indexByKey.set(key, merged.length);
      merged.push(exp);
    }
  }
  return merged;
}

// ---------- CLI ----------

function parseArgs(argv) {
  const out = {
    min: 4.5,
    nonTextMin: 3.0,
    nonText: false,
    strictBorders: false,
    preset: null,
    advisoryTextTarget: null,
  };
  let hasExplicitMin = false;
  let hasExplicitNonTextMin = false;

  const takeValue = (flag, idx) => {
    if (idx + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`);
    return argv[idx + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--fg') {
      out.fg = takeValue(a, i);
      i += 1;
    } else if (a === '--bg') {
      out.bg = takeValue(a, i);
      i += 1;
    } else if (a === '--min') {
      out.min = Number(takeValue(a, i));
      hasExplicitMin = true;
      i += 1;
    } else if (a === '--non-text-min') {
      out.nonTextMin = Number(takeValue(a, i));
      hasExplicitNonTextMin = true;
      i += 1;
    } else if (a === '--non-text') {
      out.nonText = true;
    } else if (a === '--strict-borders') {
      out.strictBorders = true;
    } else if (a === '--config') {
      out.config = takeValue(a, i);
      i += 1;
    } else if (a === '--preset') {
      out.preset = takeValue(a, i);
      i += 1;
    } else if (a.startsWith('--preset=')) {
      out.preset = a.slice('--preset='.length);
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else if (!a.startsWith('-')) {
      out.file = a;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }

  if (out.preset !== null) {
    const presetCfg = CONTRAST_PRESETS[String(out.preset).trim().toLowerCase()];
    if (!presetCfg) {
      throw new Error(`未知预设：${out.preset}（可选：projection / slide-projector / screen）`);
    }
    out.presetConfig = presetCfg;
    if (!hasExplicitMin) out.min = presetCfg.min;
    if (!hasExplicitNonTextMin) out.nonTextMin = presetCfg.nonTextMin;
    out.advisoryTextTarget = presetCfg.advisoryTextTarget;
  }

  if (!Number.isFinite(out.min) || out.min <= 0) {
    throw new Error(`无效的 --min 值：${out.min}`);
  }
  if (!Number.isFinite(out.nonTextMin) || out.nonTextMin <= 0) {
    throw new Error(`无效的 --non-text-min 值：${out.nonTextMin}`);
  }

  if (out.nonText && !hasExplicitMin) out.min = out.nonTextMin;
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.file && !args.config && !(args.fg && args.bg))) {
    console.log(
      [
        '用法：',
        '  node scripts/contrast.mjs <file.html|file.css> [--preset projection|slide-projector|screen] [--min 4.5] [--non-text-min 3.0] [--strict-borders]',
        '  node scripts/contrast.mjs --fg "#524B42" --bg "#FDFCF8" [--preset projection|screen] [--min 4.5]',
        '  node scripts/contrast.mjs --non-text --fg "#8C7F6B" --bg "#FDFCF8"',
        '  node scripts/contrast.mjs --config pairs.json [--preset projection|screen]',
        '',
        '选项：',
        '  --strict-borders  将静息次级边框 --border-control 按 >= 3.0:1 硬拦截（默认 1.4:1–3.0:1 输出 [建议]）',
      ].join('\n'),
    );
    process.exit(args.help ? 0 : 2);
  }

  let failed = 0;
  let advised = 0;
  let total = 0;

  if (args.fg && args.bg) {
    const bg = parseColor(args.bg);
    const fgRaw = parseColor(args.fg);
    if (!bg || !fgRaw) throw new Error(`无法解析颜色：${args.fg} / ${args.bg}`);
    const fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
    const ratio = contrastRatio(fg, bg);
    const ok = ratio >= args.min;
    const tag = ok ? '通过' : '失败';
    console.log(`[${tag}] ${ratio.toFixed(2)}:1  (要求 >= ${args.min.toFixed(1)}:1)  ${args.fg} on ${args.bg}`);
    if (ok && !args.nonText && args.advisoryTextTarget && ratio >= 5.5 && Number(ratio.toFixed(2)) < args.advisoryTextTarget) {
      console.log(
        `  [建议] 当前对比度 ${ratio.toFixed(2)}:1 处于亮室投影边缘区（5.5:1–7.0:1），亮室投屏建议 >= ${args.advisoryTextTarget.toFixed(1)}:1 以抗环境光洗白`,
      );
    }
    process.exit(ok ? 0 : 1);
  }

  if (args.config) {
    const raw = JSON.parse(await readFile(args.config, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.pairs || [];
    console.log(`\n配置文件验收：${args.config}（共 ${list.length} 组）`);
    for (const item of list) {
      const isNonText = Boolean(item.nonText);
      const min = item.min ?? (isNonText ? args.nonTextMin : args.min);
      const res = evaluatePair(
        item.name || `${item.fg} / ${item.bg}`,
        item.fg,
        item.bg,
        min,
        {},
        { r: 255, g: 255, b: 255, a: 1 },
        isNonText,
      );
      printResult(res, args.advisoryTextTarget);
      total += 1;
      if (!res.ok) failed += 1;
    }
  }

  if (args.file) {
    const src = await readFile(args.file, 'utf8');
    const css = extractCss(src, args.file);
    const { light, dark } = themeVars(css);
    const annotations = parseAnnotations(css);
    const contrastOnly = hasContrastOnly(css);

    const modes = [{ name: '浅色模式 (light)', vars: light, fallbackBg: { r: 255, g: 255, b: 255, a: 1 } }];
    if (dark) modes.push({ name: '暗色模式 (dark)', vars: dark, fallbackBg: { r: 18, g: 17, b: 15, a: 1 } });

    for (const m of modes) {
      const explicitPairs = annotations.map((a) => ({
        label: a.label,
        fgRef: a.fgRef,
        bgRef: a.bgRef,
        min: a.min ?? args.min,
        nonText: a.min !== null && a.min <= args.nonTextMin,
        softBorder: false,
      }));
      const autoPairs = contrastOnly
        ? []
        : mergePairs(
            autoDiscoverPairs(m.vars, args.min, args.nonTextMin),
            detectSolidStatusLightTextPairs(src, css, m.vars, args.min),
            false,
          );
      const pairs = mergePairs(autoPairs, explicitPairs, contrastOnly);

      if (pairs.length === 0) {
        console.log(`\n${m.name}：未自动发现标准语义变量，请在 CSS 中添加 /* @contrast --fg / --bg */ 或使用 --fg/--bg 参数。`);
        process.exit(2);
      }
      console.log(`\n${m.name}（共 ${pairs.length} 组）`);
      for (const p of pairs) {
        const res = evaluatePair(p.label, p.fgRef, p.bgRef, p.min, m.vars, m.fallbackBg, Boolean(p.nonText), {
          softBorder: Boolean(p.softBorder),
          softMin: p.softMin,
          strictBorders: args.strictBorders,
        });
        printResult(res, args.advisoryTextTarget);
        total += 1;
        if (res.softAdvisory) advised += 1;
        else if (!res.ok) failed += 1;
      }
    }
  }

  const passed = total - failed - advised;
  if (advised > 0) {
    console.log(`\n汇总：共测 ${total} 组，通过 ${passed} 组，建议 ${advised} 组，失败 ${failed} 组。`);
  } else {
    console.log(`\n汇总：共测 ${total} 组，通过 ${passed} 组，失败 ${failed} 组。`);
  }
  process.exit(failed > 0 ? 1 : 0);
}

let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}
if (isMain) {
  main().catch((err) => {
    console.error(`运行失败：${err.message}`);
    process.exit(2);
  });
}
