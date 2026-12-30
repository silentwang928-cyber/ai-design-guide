#!/usr/bin/env node
/**
 * contrast.mjs — 团队通用 WCAG 2.x 双层对比度离线验收脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node scripts/contrast.mjs <file.html|file.css> [--min 4.5] [--non-text-min 3.0]
 *   node scripts/contrast.mjs --fg "#524B42" --bg "#FDFCF8" [--min 4.5]
 *   node scripts/contrast.mjs --non-text --fg "#8C7F6B" --bg "#FDFCF8"
 *   node scripts/contrast.mjs --config pairs.json
 *
 * 支持在 CSS 注释中显式声明自定义检查对：
 *   /* @contrast --ink / --surface *\/
 *   /* @contrast --border-control / --surface 3.0 *\/
 *
 * 若未写 @contrast 注释，脚本会自动识别团队常用语义变量（--ink/--surface/--accent/--border-strong 等）
 * 及 Apple HIG 变量，并分别校验浅色与暗色两套主题。
 *
 * 任何一项未达标时退出码为 1，可直接接入 CI 或本地提交前验收。
 * （WCAG 相对亮度与 Alpha 混合算法参考 dickwu/apple-design-skill，MIT License）
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ---------- 颜色解析与 WCAG 计算 ----------

export function parseColor(input) {
  const s = String(input).trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3})$/);
  if (m) {
    const [r, g, b] = [...m[1]].map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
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
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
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
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const stack = [];
  const out = [];
  let buf = '';
  for (const ch of text) {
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

export function themeVars(css) {
  const light = {};
  const dark = {};
  for (const b of readBlocks(css)) {
    const sel = b.selector;
    const isPlainRoot = b.context.length === 0 && (sel === ':root' || sel === 'html');
    if (isPlainRoot) {
      for (const [k, v] of Object.entries(b.decls)) {
        if (k.startsWith('--')) light[k] = v;
      }
    }
    const inDarkMedia = b.context.some((c) => /prefers-color-scheme:\s*dark/i.test(c));
    const isManualDark =
      b.context.length === 0 &&
      (/\[data-theme=["']?dark["']?\]|\[content=["']?dark["']?\]|\.dark\b/i.test(sel));
    const isMediaDarkRoot = inDarkMedia && /:root|html/i.test(sel);
    if (isManualDark || isMediaDarkRoot) {
      for (const [k, v] of Object.entries(b.decls)) {
        if (k.startsWith('--')) dark[k] = v;
      }
    }
  }
  const hasDark = Object.keys(dark).length > 0;
  return { light, dark: hasDark ? { ...light, ...dark } : null };
}

function resolveColor(tokenOrHex, vars, depth = 0) {
  if (!tokenOrHex || depth > 8) return null;
  let val = tokenOrHex.trim();
  if (val.startsWith('--')) {
    if (!vars[val]) return null;
    return resolveColor(vars[val], vars, depth + 1);
  }
  const varMatch = val.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/);
  if (varMatch) {
    const inner = vars[varMatch[1]] ?? varMatch[2];
    return inner ? resolveColor(inner, vars, depth + 1) : null;
  }
  return parseColor(val);
}

// 从 CSS 注释 /* @contrast --fg / --bg [min] [说明] */ 提取显式配对
function parseAnnotations(css) {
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

// 自动推断常见团队语义色对 + 控件边框非文字对 + 兼容 Apple 变量
function autoDiscoverPairs(vars, textMin, nonTextMin) {
  const pairs = [];
  const add = (label, fgRef, bgRef, min) => {
    if (resolveColor(fgRef, vars) && resolveColor(bgRef, vars)) {
      pairs.push({ label, fgRef, bgRef, min });
    }
  };

  // 1) 团队通用语义色板
  const inks = ['--ink', '--text', '--fg', '--text-primary'].filter((k) => vars[k]);
  const ink2s = ['--ink-2', '--text-2', '--text-secondary', '--muted'].filter((k) => vars[k]);
  const surfaces = ['--surface', '--card', '--bg', '--canvas', '--rail-bg', '--surface-soft'].filter((k) => vars[k]);

  for (const fg of inks) {
    for (const bg of surfaces) add(`主文字 ${fg} / ${bg}`, fg, bg, textMin);
  }
  for (const fg of ink2s) {
    for (const bg of surfaces) add(`次文字 ${fg} / ${bg}`, fg, bg, textMin);
  }

  add('主按钮文字 --accent-fg / --accent', '--accent-fg', '--accent', textMin);
  add('强调前景色 --accent-ink / --accent-soft', '--accent-ink', '--accent-soft', textMin);
  add('强调前景色 --accent-ink / --surface', '--accent-ink', '--surface', textMin);
  add('高亮标注 --mark-ink / --mark-bg', '--mark-ink', '--mark-bg', textMin);
  add('成功态 --ok-ink / --ok-soft', '--ok-ink', '--ok-soft', textMin);
  add('警示态 --warn-ink / --warn-soft', '--warn-ink', '--warn-soft', textMin);
  add('错误态 --danger-ink / --danger-soft', '--danger-ink', '--danger-soft', textMin);
  add('浮层提示 --tooltip-fg / --tooltip-bg', '--tooltip-fg', '--tooltip-bg', textMin);

  // 非文字 UI 控件边界（WCAG 1.4.11 >= 3:1）
  const ctrlBorders = ['--border-control', '--border-strong', '--input-border'].filter((k) => vars[k]);
  const ctrlSurfaces = ['--surface', '--bg', '--rail-bg'].filter((k) => vars[k]);
  for (const b of ctrlBorders) {
    for (const bg of ctrlSurfaces) {
      add(`控件边框(非文字) ${b} / ${bg}`, b, bg, nonTextMin);
    }
  }

  // 2) 兼容 Apple HIG 变量名
  if (pairs.length === 0 && vars['--bg-grouped'] && vars['--label']) {
    add('主文字 --label / --bg-grouped', '--label', '--bg-grouped', textMin);
    add('次文字 --label-2 / --bg-cell', '--label-2', '--bg-cell', textMin);
    add('次文字 --label-2 / --bg-grouped', '--label-2', '--bg-grouped', textMin);
    add('占位文字 --placeholder / --bg-grouped', '--placeholder', '--bg-grouped', textMin);
    add('主按钮白字 #ffffff / --accent-fill', '#ffffff', '--accent-fill', textMin);
    add('强调文字 --accent-text / --bg-cell', '--accent-text', '--bg-cell', textMin);
  }

  return pairs;
}

function evaluatePair(label, fgRef, bgRef, min, vars, canvasFallback) {
  const bgRaw = resolveColor(bgRef, vars);
  const fgRaw = resolveColor(fgRef, vars);
  if (!bgRaw || !fgRaw) {
    return { ok: false, missing: true, label, fgRef, bgRef, min };
  }
  const bg = bgRaw.a < 1 ? composite(bgRaw, canvasFallback) : bgRaw;
  const fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
  const ratio = contrastRatio(fg, bg);
  const fgDisplay = fgRef.startsWith('--') ? `${fgRef}(${vars[fgRef]})` : fgRef;
  const bgDisplay = bgRef.startsWith('--') ? `${bgRef}(${vars[bgRef]})` : bgRef;
  return { ok: ratio >= min, ratio, min, label, fgDisplay, bgDisplay };
}

function printResult(res) {
  if (res.missing) {
    console.log(`  [缺失] ${res.label}（找不到有效颜色：${res.fgRef} / ${res.bgRef}）`);
    return;
  }
  const tag = res.ok ? '通过' : '失败';
  console.log(
    `  [${tag}] ${res.ratio.toFixed(2).padStart(5)}:1  (要求 >= ${res.min.toFixed(1)}:1)  ${res.label}  [${res.fgDisplay} on ${res.bgDisplay}]`,
  );
}

// ---------- CLI ----------

function parseArgs(argv) {
  const out = { min: 4.5, nonTextMin: 3.0, nonText: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--fg') out.fg = argv[++i];
    else if (a === '--bg') out.bg = argv[++i];
    else if (a === '--min') out.min = Number(argv[++i]);
    else if (a === '--non-text-min') out.nonTextMin = Number(argv[++i]);
    else if (a === '--non-text') out.nonText = true;
    else if (a === '--config') out.config = argv[++i];
    else if (a === '-h' || a === '--help') out.help = true;
    else if (!a.startsWith('-')) out.file = a;
    else throw new Error(`未知参数：${a}`);
  }
  if (out.nonText && !argv.includes('--min')) out.min = out.nonTextMin;
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.file && !args.config && !(args.fg && args.bg))) {
    console.log(
      [
        '用法：',
        '  node scripts/contrast.mjs <file.html|file.css> [--min 4.5] [--non-text-min 3.0]',
        '  node scripts/contrast.mjs --fg "#524B42" --bg "#FDFCF8" [--min 4.5]',
        '  node scripts/contrast.mjs --non-text --fg "#8C7F6B" --bg "#FDFCF8"',
        '  node scripts/contrast.mjs --config pairs.json',
      ].join('\n'),
    );
    process.exit(args.help ? 0 : 2);
  }

  let failed = 0;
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
    process.exit(ok ? 0 : 1);
  }

  if (args.config) {
    const raw = JSON.parse(await readFile(args.config, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.pairs || [];
    console.log(`\n配置文件验收：${args.config}（共 ${list.length} 组）`);
    for (const item of list) {
      const min = item.min ?? (item.nonText ? args.nonTextMin : args.min);
      const res = evaluatePair(item.name || `${item.fg} / ${item.bg}`, item.fg, item.bg, min, {}, { r: 255, g: 255, b: 255, a: 1 });
      printResult(res);
      total += 1;
      if (!res.ok) failed += 1;
    }
  }

  if (args.file) {
    const src = await readFile(args.file, 'utf8');
    const css = extractCss(src, args.file);
    const { light, dark } = themeVars(css);
    const annotations = parseAnnotations(css);

    const modes = [{ name: '浅色模式 (light)', vars: light, fallbackBg: { r: 255, g: 255, b: 255, a: 1 } }];
    if (dark) modes.push({ name: '暗色模式 (dark)', vars: dark, fallbackBg: { r: 18, g: 17, b: 15, a: 1 } });

    for (const m of modes) {
      const pairs = annotations.length
        ? annotations.map((a) => ({
            label: a.label,
            fgRef: a.fgRef,
            bgRef: a.bgRef,
            min: a.min ?? args.min,
          }))
        : autoDiscoverPairs(m.vars, args.min, args.nonTextMin);

      if (pairs.length === 0) {
        console.log(`\n${m.name}：未自动发现标准语义变量，请在 CSS 中添加 /* @contrast --fg / --bg */ 或使用 --fg/--bg 参数。`);
        process.exit(2);
      }
      console.log(`\n${m.name}（共 ${pairs.length} 组）`);
      for (const p of pairs) {
        const res = evaluatePair(p.label, p.fgRef, p.bgRef, p.min, m.vars, m.fallbackBg);
        printResult(res);
        total += 1;
        if (!res.ok) failed += 1;
      }
    }
  }

  console.log(`\n汇总：共测 ${total} 组，通过 ${total - failed} 组，失败 ${failed} 组。`);
  process.exit(failed > 0 ? 1 : 0);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`运行失败：${err.message}`);
    process.exit(2);
  });
}
