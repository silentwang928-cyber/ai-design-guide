#!/usr/bin/env node
/**
 * lint-slides.mjs — 团队演示文稿（原生 .pptx 为主，兼容 HTML / Marp·Slidev MD）工程底线静态体检脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node scripts/lint-slides.mjs <deck.pptx|deck.html|deck.md> [--mode projection|screen] [--min-body-pt 18] [--max-words 120] [--allow-4-3] [--original template.pptx] [--json]
 *
 * 11 项可机器验收检查（原生 .pptx 全覆盖，HTML/MD 覆盖前 10 项）：
 *   1. aspect-ratio             16:9 画布比例与尺寸规范（标记旧版 10×5.625 in 换算提醒；--allow-4-3 可豁免 4:3）
 *   2. cjk-font-safety          CJK 字体安全（[FAIL] SimSun/NSimSun/宋体含主题 Hans/Hant；[WARN] 未兜底 STZhongsong/华文中宋、缺失东亚字体或纯 macOS 字体无回退）
 *   3. font-size-floor          %H 归一化字号底线（含 normAutofit fontScale 缩放后真实字号、表格与中文页脚豁免；<10pt FAIL、<min-body-pt 按模式 WARN/FAIL）
 *   4. contrast-projection      投影/屏显双层对比度（复用 ./contrast.mjs：直系 solidFill、p:clrMapOvr、z-order 底层填充/fillRef、gradFill/pic 转 WARN、含 cxnSp 框线）
 *   5. safe-zone-margin         安全区与画布溢出（含 p:graphicFrame p:xfrm 越界 FAIL；核心文本落入外缘 4.5%/0.60in 或底部 10% 危险带 WARN，豁免中英文页脚/页码）
 *   6. text-overlap-heuristic   PPTX 文本框垂直爆框估算（支持透明文本框叠底色容器判定与 normAutofit）、表格窄列劈断数值提醒与 AABB 碰撞重叠检测
 *   7. slide-density            单页字数（中文字 + 英文词）、项目符号密度（<=5）与表格行列预算（<=5 行含表头 × 4 列，宽表上限 5 列；排除备注与 <!-- @slide-appendix -->）
 *   8. anti-slop-and-projector  反廉价与去卡片化（[FAIL] Emoji、3D 图表；[WARN] 分隔线/图片/扁平块投影、色块+硬框双叠、叠层卡片墙 >50%、空心巨卡、ASCII 下标/文件前缀、标题下划线）
 *   9. style-sprawl             样式蔓延控制（>3 字体家族或 >8 非主题色 WARN）
 *  10. placeholders-and-blanks  占位符残留（跳过等宽代码框防误报）、虚假数据味（99.9% WARN）与空白页（纯矢量图示页不误判）
 *  11. ooxml-repair-safety      PowerPoint 静默损坏/文件修复预防（图表 stacked outEnd/断轴/crossesAt/重序、DrawingML srgbClr/prstDash/NaN/重表样式/空 txBody、孤立 timing spid/重 layout rel/共享 notes·tags、ZIP 目录项与中文宽字距）
 *
 * 退出码：
 *   0 = 0 项 [FAIL]（允许存在 [WARN]）
 *   1 = 至少 1 项 [FAIL]
 *   2 = 参数错误、文件不可读或损坏输入
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import {
  parseColor,
  composite,
  contrastRatio,
  extractCss,
  readBlocks,
  themeVars,
  resolveColor,
  hasContrastOnly,
  parseAnnotations,
  autoDiscoverPairs,
  evaluatePair,
} from './contrast.mjs';

// ---------- 常量与通用规则 ----------

const EMU_PER_INCH = 914400;
const EMU_PER_PT = 12700;
const REF_HEIGHT_PT = 540; // 13.333 × 7.5 in = 960 × 540 pt
const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;

const SIMSUN_RE = /\b(?:SimSun|NSimSun|SimSun-ExtB)\b|宋体|新宋体/i;
const ZHONGSONG_RE = /\bSTZhongsong\b|华文中宋/i;
const MULTI_WEIGHT_SERIF_RE = /\b(?:Noto\s+Serif\s+(?:SC|CJK\s+SC)|Source\s+Han\s+Serif(?:\s+SC)?|Songti\s+SC)\b|思源宋体/i;
const VALID_PRST_DASH = new Set([
  'solid',
  'dot',
  'dash',
  'lgDash',
  'dashDot',
  'lgDashDot',
  'lgDashDotDot',
  'sysDash',
  'sysDot',
  'sysDashDot',
  'sysDashDotDot',
]);
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g;
const EMOJI_RE = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu;
const CHART_3D_RE = /<(?:[a-zA-Z0-9_-]+:)?(bar3DChart|pie3DChart|line3DChart|area3DChart|surface3DChart)\b/gi;

const MACOS_ONLY_CJK_FONTS = [
  'pingfang sc',
  'pingfang tc',
  'pingfang hk',
  'hiragino sans gb',
  'stheiti',
  'heiti sc',
  'songti sc',
  'kaiti sc',
  'apple ligothic',
];

const CROSS_PLATFORM_CJK_FONTS = [
  'microsoft yahei',
  '微软雅黑',
  'noto sans sc',
  'noto sans cjk sc',
  'noto serif sc',
  'source han sans',
  'source han sans sc',
  'source han serif',
  '思源黑体',
  '思源宋体',
  'harmonyos sans',
  'misans',
  'alibaba puhuiti',
  'wenquanyi',
  'simhei',
  '黑体',
];

const GENERIC_CSS_FONTS = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'cursive',
  'fantasy',
  'emoji',
  'math',
  'fangsong',
  '-apple-system',
  'blinkmacsystemfont',
  'inherit',
  'initial',
  'unset',
]);

const PLACEHOLDER_REGEXES = [
  { label: 'Lorem ipsum', re: /\bLorem\s+ipsum\b/i },
  { label: 'Click to add', re: /Click\s+to\s+add\b/i },
  { label: '单击此处添加', re: /单击此处添加/ },
  { label: 'TBD/TODO', re: /\b(?:TBD|TODO|FIXME|XXX)\b/i },
  { label: '中文占位标记', re: /\[(?:待补充|待填|必填|占位|待定)\]/ },
  { label: '英文占位标记', re: /\[(?:placeholder|insert\s+[^\]]+)\]/i },
  { label: '模板插值占位', re: /\{\{\s*(?:title|subtitle|content|placeholder|todo)\s*\}\}/i },
  { label: '下划线空白占位符', re: /_{3,}/ },
];

const PYTHON_DUNDERS = new Set([
  'init', 'new', 'del', 'repr', 'str', 'len', 'call', 'iter', 'next', 'enter', 'exit',
  'name', 'main', 'file', 'dict', 'doc', 'all', 'eq', 'lt', 'le', 'gt', 'ge', 'ne',
  'hash', 'bool', 'add', 'sub', 'mul', 'getitem', 'setitem', 'contains',
]);

const MONOSPACE_FONT_RE = /(?:mono|consolas|courier|menlo|monaco|fira\s*code|cascadia|jetbrains|inconsolata|hack|source\s*code)/i;
const RAW_MATH_SUBSCRIPT_RE = /(?:[στμηΔλωαβγΦφ]_[A-Za-z0-9]{1,4}\b|\b[FTVIKRPMENQ]_[a-zA-Z0-9]{1,3}\b)/g;
const RAW_FILENAME_PREFIX_RE = /(?:(?:^|[\s（(【\[])\d{2,3}_\s*[\u4e00-\u9fff]|(?:^|[\s（(【\[])(?:fig|img|pic|chart|tbl|table|slide|sec|step)_\d{1,3}_[A-Za-z0-9\u4e00-\u9fff-]*)/gi;
const SIGNED_NUM_SERIES_RE = /-\d+(?:\.\d+)?(?:\s*\/\s*[+-]?\d+(?:\.\d+)?)+/;

const FAKE_STAT_RE = /(?:99\.9+%|100%\s*(?:成功|满意|覆盖|准确率|提升)|\b10x\b|10\s*倍提升)/gi;

const DEFAULT_CLR_MAP = {
  bg1: 'lt1',
  tx1: 'dk1',
  bg2: 'lt2',
  tx2: 'dk2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hlink: 'hlink',
  folHlink: 'folHlink',
};

// ---------- 纯 JS ZIP Central Directory 读取器 ----------

function openZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('文件不是有效的 ZIP/PPTX 归档（长度不足）');
  }

  // 从文件尾部反向搜索 End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无法定位 ZIP Central Directory（文件可能已损坏或非标准 .pptx）');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('ZIP Central Directory 偏移越界，文件已损坏');
  }

  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i += 1) {
    const sig = buf.readUInt32LE(pos);
    if (sig !== 0x02014b50) {
      throw new Error(`ZIP Central Directory 条目签名异常（位置 ${pos}）`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > buf.length) {
      throw new Error('ZIP 条目文件名越界');
    }
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const name = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    entries.set(name, { name, method, compSize, uncompSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  function getBuffer(name) {
    const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
    const meta = entries.get(normalized);
    if (!meta) return null;
    const lh = meta.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`ZIP Local File Header 损坏：${normalized}`);
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + meta.compSize;
    if (dataEnd > buf.length) {
      throw new Error(`ZIP 条目数据区越界：${normalized}`);
    }
    if (meta.uncompSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`ZIP 条目过大（超过 50MB 安全上限）：${normalized}`);
    }
    const slice = buf.subarray(dataStart, dataEnd);
    if (meta.method === 0) return slice;
    if (meta.method === 8) {
      const inflated = inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      return inflated;
    }
    throw new Error(`不支持的 ZIP 压缩算法（method=${meta.method}）：${normalized}`);
  }

  function getText(name) {
    const b = getBuffer(name);
    return b ? b.toString('utf8') : null;
  }

  return {
    list: () => [...entries.keys()],
    has: (name) => entries.has(name.replace(/\\/g, '/').replace(/^\/+/, '')),
    getBuffer,
    getText,
  };
}

// ---------- 轻量 XML / HTML 平衡标签工具 ----------

function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&');
}

function parseAttrs(attrStr) {
  const attrs = {};
  if (!attrStr) return attrs;
  for (const m of attrStr.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 在 XML 片段中查找所有指定标签（支持同名嵌套），返回顶层匹配节点数组。
 */
function findElements(xml, tagName) {
  if (!xml) return [];
  const escaped = escapeRegExp(tagName);
  const tokenRe = new RegExp(`<(\\/?)${escaped}(?=[\\s/>])([^>]*)>`, 'g');
  const results = [];
  let depth = 0;
  let openMatch = null;

  for (const m of xml.matchAll(tokenRe)) {
    const isClose = m[1] === '/';
    const rest = m[2] || '';
    const isSelfClose = !isClose && /\/\s*$/.test(rest);
    const attrPart = isSelfClose ? rest.replace(/\/\s*$/, '') : rest;

    if (!isClose && isSelfClose) {
      if (depth === 0) {
        results.push({
          tag: tagName,
          attrs: parseAttrs(attrPart),
          raw: m[0],
          inner: '',
          selfClosing: true,
          start: m.index,
          end: m.index + m[0].length,
        });
      }
    } else if (!isClose) {
      if (depth === 0) {
        openMatch = {
          tag: tagName,
          attrs: parseAttrs(attrPart),
          start: m.index,
          innerStart: m.index + m[0].length,
        };
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && openMatch) {
        results.push({
          tag: tagName,
          attrs: openMatch.attrs,
          raw: xml.slice(openMatch.start, m.index + m[0].length),
          inner: xml.slice(openMatch.innerStart, m.index),
          selfClosing: false,
          start: openMatch.start,
          end: m.index + m[0].length,
        });
        openMatch = null;
      }
    }
  }
  return results;
}

/**
 * 提取某个容器 XML 内的直接子元素（只关心指定标签集合，保持原始顺序且正确处理嵌套）。
 */
function findDirectChildren(xml, targetTagSet) {
  if (!xml) return [];
  const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  const results = [];
  let depth = 0;
  let active = null;

  for (const m of xml.matchAll(tokenRe)) {
    const isClose = m[1] === '/';
    const tag = m[2];
    const rest = m[3] || '';
    const isSelfClose = !isClose && /\/\s*$/.test(rest);
    const attrPart = isSelfClose ? rest.replace(/\/\s*$/, '') : rest;

    if (!isClose && isSelfClose) {
      if (depth === 0 && targetTagSet.has(tag)) {
        results.push({
          tag,
          attrs: parseAttrs(attrPart),
          raw: m[0],
          inner: '',
          selfClosing: true,
        });
      }
    } else if (!isClose) {
      if (depth === 0 && targetTagSet.has(tag)) {
        active = {
          tag,
          attrs: parseAttrs(attrPart),
          start: m.index,
          innerStart: m.index + m[0].length,
        };
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && active) {
        results.push({
          tag: active.tag,
          attrs: active.attrs,
          raw: xml.slice(active.start, m.index + m[0].length),
          inner: xml.slice(active.innerStart, m.index),
          selfClosing: false,
        });
        active = null;
      }
    }
  }
  return results;
}

// ---------- 通用文本与计数工具 ----------

function countWordsAndCjk(text) {
  if (!text) return { cjk: 0, latin: 0, total: 0 };
  const cjk = (text.match(CJK_CHAR_RE) || []).length;
  const withoutCjk = text.replace(CJK_CHAR_RE, ' ');
  const latin = (withoutCjk.match(LATIN_WORD_RE) || []).length;
  return { cjk, latin, total: cjk + latin };
}

function hasCjkText(text) {
  return /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(text || '');
}

function snippet(text, maxLen = 28) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractEmojis(text) {
  return [...new Set((text || '').match(EMOJI_RE) || [])];
}

function findPlaceholders(text, format = 'pptx') {
  const hits = [];
  const target = format === 'markdown' ? String(text || '').replace(/^\s*_{3,}\s*$/gm, ' ') : String(text || '');
  for (const p of PLACEHOLDER_REGEXES) {
    if (p.re.test(target)) hits.push(p.label);
  }
  if (format !== 'markdown') {
    for (const m of target.matchAll(/__([\u4e00-\u9fffA-Za-z0-9]{1,8})__/g)) {
      if (!PYTHON_DUNDERS.has(m[1].toLowerCase())) {
        hits.push(`双下划线占位/Markdown残留(${m[0]})`);
        break;
      }
    }
  }
  return hits;
}

function findRawNotationLeaks(text) {
  const raw = String(text || '');
  const subs = [...new Set((raw.match(RAW_MATH_SUBSCRIPT_RE) || []).map((s) => s.trim()))];
  const prefixes = [...new Set((raw.match(RAW_FILENAME_PREFIX_RE) || []).map((s) => s.trim()))];
  return { subs, prefixes };
}

function estimateRunVisualWidthPt(text, pt) {
  let w = 0;
  for (const ch of String(text || '')) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch)) {
      w += pt * 1.02;
    } else if (/\s/.test(ch)) {
      w += pt * 0.30;
    } else if (/[A-ZMW@#%&+=×÷≥≤±—–]/.test(ch)) {
      w += pt * 0.66;
    } else {
      w += pt * 0.56;
    }
  }
  return w;
}

function estimateTextBoxMetrics(sh, slideHeightPt, overrideBoxHpt = null) {
  if (!sh.box || sh.box.cx <= 0 || sh.box.cy <= 0 || !sh.paragraphs || sh.paragraphs.length === 0) {
    return null;
  }
  const boxWpt = sh.box.cx / EMU_PER_PT;
  const boxHpt = overrideBoxHpt !== null && overrideBoxHpt > 0 ? overrideBoxHpt : sh.box.cy / EMU_PER_PT;
  const insets = sh.insets || { l: 91440, r: 91440, t: 45720, b: 45720 };
  const availWpt = Math.max(boxWpt - (insets.l + insets.r) / EMU_PER_PT, boxWpt * 0.65);
  const availHpt = Math.max(boxHpt - (insets.t + insets.b) / EMU_PER_PT, boxHpt * 0.65);
  const fallbackPt = (['title', 'ctrTitle'].includes(sh.phType) ? 28 : 18) * (sh.fontScale || 1);

  let totalLines = 0;
  let estHeightPt = 0;
  const nonEmptyParas = sh.paragraphs.filter((p) => p.text.trim().length > 0);
  if (nonEmptyParas.length === 0) return null;

  for (let idx = 0; idx < nonEmptyParas.length; idx += 1) {
    const p = nonEmptyParas[idx];
    let maxPt = 0;
    // 支持段内 <a:br/> 强制换行分段计算
    let segWidth = 0;
    let paraLines = 0;
    for (const seg of p.segments) {
      if (seg.br) {
        paraLines += Math.max(1, Math.ceil(segWidth / Math.max(availWpt, 24)));
        segWidth = 0;
        continue;
      }
      const pt = seg.pt || fallbackPt;
      if (pt > maxPt) maxPt = pt;
      segWidth += estimateRunVisualWidthPt(seg.text, pt);
    }
    paraLines += Math.max(1, Math.ceil(segWidth / Math.max(availWpt, 24)));
    if (maxPt <= 0) maxPt = fallbackPt;

    const lineHeightPt = p.lnSpcPts ? p.lnSpcPts : maxPt * (p.lnSpcMult || 1.18);
    totalLines += paraLines;
    estHeightPt += (idx > 0 ? p.spcBefPt : 0) + paraLines * lineHeightPt + (idx < nonEmptyParas.length - 1 ? p.spcAftPt : 0);
  }

  return {
    boxWpt,
    boxHpt,
    availWpt,
    availHpt,
    totalLines,
    estHeightPt,
    rawRatio: estHeightPt / Math.max(boxHpt, 1),
    availRatio: estHeightPt / Math.max(availHpt, 1),
    scaleToRef: REF_HEIGHT_PT / slideHeightPt,
  };
}

function findFakeStats(text) {
  return [...new Set((text || '').match(FAKE_STAT_RE) || [])];
}

function isMacOsOnlyCjkFont(name) {
  const n = String(name || '').trim().toLowerCase();
  return MACOS_ONLY_CJK_FONTS.includes(n);
}

function isCrossPlatformCjkFont(name) {
  const n = String(name || '').trim().toLowerCase();
  return CROSS_PLATFORM_CJK_FONTS.some((f) => n === f || n.includes(f));
}

function normalizeRgbHex(c) {
  if (!c) return null;
  const r = Math.max(0, Math.min(255, Math.round(c.r)));
  const g = Math.max(0, Math.min(255, Math.round(c.g)));
  const b = Math.max(0, Math.min(255, Math.round(c.b)));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1).toUpperCase()}`;
}

function makeCheck(id, title, status, summary, details = []) {
  return { id, title, status, summary, details };
}

// ---------- OOXML 颜色 / 主题 / 字体解析 ----------

function parseClrScheme(themeXml) {
  const map = {};
  if (!themeXml) return map;
  const schemes = findElements(themeXml, 'a:clrScheme');
  if (schemes.length === 0) return map;
  const inner = schemes[0].inner;
  const keys = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  for (const key of keys) {
    const els = findElements(inner, `a:${key}`);
    if (els.length === 0) continue;
    const node = els[0].inner;
    const srgb = node.match(/<a:srgbClr\b[^>]*val=["']([0-9A-Fa-f]{6})["']/i);
    if (srgb) {
      map[key] = `#${srgb[1].toUpperCase()}`;
      continue;
    }
    const sys = node.match(/<a:sysClr\b[^>]*lastClr=["']([0-9A-Fa-f]{6})["']/i);
    if (sys) {
      map[key] = `#${sys[1].toUpperCase()}`;
      continue;
    }
    const sysVal = node.match(/<a:sysClr\b[^>]*val=["']([^"']+)["']/i);
    if (sysVal) {
      map[key] = /windowText/i.test(sysVal[1]) ? '#000000' : '#FFFFFF';
    }
  }
  return map;
}

function parseClrMap(masterXml) {
  const out = { ...DEFAULT_CLR_MAP };
  if (!masterXml) return out;
  const m = masterXml.match(/<p:clrMap\b([^>]*?)\/?>/);
  if (!m) return out;
  const attrs = parseAttrs(m[1]);
  for (const [k, v] of Object.entries(attrs)) {
    if (k in out && v) out[k] = v;
  }
  return out;
}

function parseClrMapOvr(xml, baseClrMap) {
  const out = { ...baseClrMap };
  if (!xml) return out;
  const ovr = findElements(xml, 'p:clrMapOvr')[0];
  if (!ovr) return out;
  const m = ovr.inner.match(/<a:overrideClrMapping\b([^>]*?)\/?>/i);
  if (!m) return out;
  const attrs = parseAttrs(m[1]);
  for (const [k, v] of Object.entries(attrs)) {
    if (k in out && v) out[k] = v;
  }
  return out;
}

function applyOoxmlColorTransforms(baseColor, innerXml) {
  if (!baseColor || !innerXml) return baseColor;
  let { r, g, b, a } = baseColor;

  const alphaM = innerXml.match(/<a:alpha\b[^>]*val=["'](\d+)["']/i);
  if (alphaM) a = Math.max(0, Math.min(1, parseInt(alphaM[1], 10) / 100000));

  const tintM = innerXml.match(/<a:tint\b[^>]*val=["'](\d+)["']/i);
  if (tintM) {
    const t = parseInt(tintM[1], 10) / 100000;
    r = r * t + 255 * (1 - t);
    g = g * t + 255 * (1 - t);
    b = b * t + 255 * (1 - t);
  }

  const shadeM = innerXml.match(/<a:shade\b[^>]*val=["'](\d+)["']/i);
  if (shadeM) {
    const s = parseInt(shadeM[1], 10) / 100000;
    r *= s;
    g *= s;
    b *= s;
  }

  const lumModM = innerXml.match(/<a:lumMod\b[^>]*val=["'](\d+)["']/i);
  const lumOffM = innerXml.match(/<a:lumOff\b[^>]*val=["'](-?\d+)["']/i);
  if (lumModM || lumOffM) {
    const mod = lumModM ? parseInt(lumModM[1], 10) / 100000 : 1;
    const off = lumOffM ? (parseInt(lumOffM[1], 10) / 100000) * 255 : 0;
    r = Math.max(0, Math.min(255, r * mod + off));
    g = Math.max(0, Math.min(255, g * mod + off));
    b = Math.max(0, Math.min(255, b * mod + off));
  }

  return { r, g, b, a };
}

function resolveOoxmlColorNode(xmlFrag, schemeColors, clrMap) {
  if (!xmlFrag) return null;

  const srgbNodes = findElements(xmlFrag, 'a:srgbClr');
  if (srgbNodes.length > 0) {
    const val = srgbNodes[0].attrs.val;
    if (val && /^[0-9a-f]{6}$/i.test(val)) {
      const hex = `#${val.toUpperCase()}`;
      const c = applyOoxmlColorTransforms(parseColor(hex), srgbNodes[0].inner);
      return { color: c, hex: normalizeRgbHex(c), source: hex, isTheme: false };
    }
  }

  const schemeNodes = findElements(xmlFrag, 'a:schemeClr');
  if (schemeNodes.length > 0) {
    const rawKey = schemeNodes[0].attrs.val;
    const mappedKey = clrMap[rawKey] || rawKey;
    const hex = schemeColors[mappedKey] || schemeColors[rawKey];
    if (hex) {
      const c = applyOoxmlColorTransforms(parseColor(hex), schemeNodes[0].inner);
      return { color: c, hex: normalizeRgbHex(c), source: `scheme:${rawKey}(${hex})`, isTheme: true };
    }
  }

  const sysNodes = findElements(xmlFrag, 'a:sysClr');
  if (sysNodes.length > 0) {
    const lastClr = sysNodes[0].attrs.lastClr;
    const hex = lastClr && /^[0-9a-f]{6}$/i.test(lastClr)
      ? `#${lastClr.toUpperCase()}`
      : /windowText/i.test(sysNodes[0].attrs.val || '') ? '#000000' : '#FFFFFF';
    const c = applyOoxmlColorTransforms(parseColor(hex), sysNodes[0].inner);
    return { color: c, hex: normalizeRgbHex(c), source: hex, isTheme: true };
  }

  return null;
}

function extractSolidFillColor(xmlFrag, schemeColors, clrMap) {
  if (!xmlFrag) return null;
  const fills = findElements(xmlFrag, 'a:solidFill');
  if (fills.length === 0) return null;
  return resolveOoxmlColorNode(fills[0].inner, schemeColors, clrMap);
}

function extractDirectSolidFillColor(xmlFrag, schemeColors, clrMap) {
  if (!xmlFrag) return null;
  const fills = findDirectChildren(xmlFrag, new Set(['a:solidFill']));
  if (fills.length === 0) return null;
  return resolveOoxmlColorNode(fills[0].inner, schemeColors, clrMap);
}

function extractSlideBgInfo(xml, schemeColors, clrMap) {
  if (!xml) return null;
  const bgs = findElements(xml, 'p:bg');
  if (bgs.length === 0) return null;
  const bgInner = bgs[0].inner;
  const bgPr = findElements(bgInner, 'p:bgPr')[0];
  if (bgPr) {
    const kids = findDirectChildren(bgPr.inner, new Set(['a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill']));
    for (const ch of kids) {
      if (ch.tag === 'a:solidFill') {
        const c = resolveOoxmlColorNode(ch.inner, schemeColors, clrMap);
        if (c) return { kind: 'solid', ...c };
      } else if (ch.tag === 'a:gradFill') {
        return { kind: 'gradient', color: null, hex: null, source: 'bg:gradFill' };
      } else if (ch.tag === 'a:blipFill') {
        return { kind: 'image', color: null, hex: null, source: 'bg:blipFill' };
      } else if (ch.tag === 'a:pattFill') {
        return { kind: 'pattern', color: null, hex: null, source: 'bg:pattFill' };
      }
    }
  }
  const bgRef = findElements(bgInner, 'p:bgRef')[0];
  if (bgRef && bgRef.attrs.idx !== '0') {
    const c = resolveOoxmlColorNode(bgRef.inner, schemeColors, clrMap);
    if (c) return { kind: 'solid', ...c };
  }
  return null;
}

function extractThemeFonts(themeXml) {
  const out = {
    majorLatin: '',
    majorEa: '',
    minorLatin: '',
    minorEa: '',
    majorHans: '',
    majorHant: '',
    minorHans: '',
    minorHant: '',
  };
  if (!themeXml) return out;
  const fontSchemes = findElements(themeXml, 'a:fontScheme');
  if (fontSchemes.length === 0) return out;
  const fsInner = fontSchemes[0].inner;
  const maj = findElements(fsInner, 'a:majorFont')[0];
  const min = findElements(fsInner, 'a:minorFont')[0];
  const extractScriptFont = (inner, scriptName) => {
    for (const m of inner.matchAll(/<a:font\b([^>]*?)\/?>/gi)) {
      const attrs = parseAttrs(m[1]);
      if ((attrs.script || '').toLowerCase() === scriptName.toLowerCase() && attrs.typeface) {
        return attrs.typeface.trim();
      }
    }
    return '';
  };
  if (maj) {
    const lat = maj.inner.match(/<a:latin\b[^>]*typeface=["']([^"']*)["']/i);
    const ea = maj.inner.match(/<a:ea\b[^>]*typeface=["']([^"']*)["']/i);
    out.majorLatin = lat ? decodeXmlEntities(lat[1]).trim() : '';
    out.majorEa = ea ? decodeXmlEntities(ea[1]).trim() : '';
    out.majorHans = extractScriptFont(maj.inner, 'Hans');
    out.majorHant = extractScriptFont(maj.inner, 'Hant');
  }
  if (min) {
    const lat = min.inner.match(/<a:latin\b[^>]*typeface=["']([^"']*)["']/i);
    const ea = min.inner.match(/<a:ea\b[^>]*typeface=["']([^"']*)["']/i);
    out.minorLatin = lat ? decodeXmlEntities(lat[1]).trim() : '';
    out.minorEa = ea ? decodeXmlEntities(ea[1]).trim() : '';
    out.minorHans = extractScriptFont(min.inner, 'Hans');
    out.minorHant = extractScriptFont(min.inner, 'Hant');
  }
  return out;
}

function resolveThemeFontAlias(typeface, themeFonts) {
  if (!typeface) return '';
  if (typeface === '+mj-lt') return themeFonts.majorLatin || '';
  if (typeface === '+mn-lt') return themeFonts.minorLatin || '';
  if (typeface === '+mj-ea') return themeFonts.majorEa || themeFonts.majorHans || '';
  if (typeface === '+mn-ea') return themeFonts.minorEa || themeFonts.minorHans || '';
  return typeface;
}

function parseRelsList(relsXml) {
  const list = [];
  if (!relsXml) return list;
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/gi)) {
    const attrs = parseAttrs(m[1]);
    if (attrs.Id && attrs.Target) {
      list.push({
        id: attrs.Id,
        target: attrs.Target.replace(/\\/g, '/'),
        type: attrs.Type || '',
        targetMode: attrs.TargetMode || '',
      });
    }
  }
  return list;
}

function parseRelsMap(relsXml) {
  const map = new Map();
  for (const rel of parseRelsList(relsXml)) {
    map.set(rel.id, { target: rel.target, type: rel.type, targetMode: rel.targetMode });
  }
  return map;
}

function resolveRelPath(baseDir, target) {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  const parts = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of target.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function extractXfrm(xmlFrag) {
  if (!xmlFrag) return null;
  const xfrm =
    findDirectChildren(xmlFrag, new Set(['a:xfrm', 'p:xfrm']))[0] ||
    findElements(xmlFrag, 'a:xfrm')[0] ||
    findElements(xmlFrag, 'p:xfrm')[0];
  if (!xfrm) return null;
  const inner = xfrm.inner;
  const offM = inner.match(/<a:off\b([^>]*?)\/?>/i);
  const extM = inner.match(/<a:ext\b([^>]*?)\/?>/i);
  if (!offM || !extM) return null;
  const off = parseAttrs(offM[1]);
  const ext = parseAttrs(extM[1]);
  const x = Number(off.x);
  const y = Number(off.y);
  const cx = Number(ext.cx);
  const cy = Number(ext.cy);
  if (![x, y, cx, cy].every(Number.isFinite)) return null;

  const chOffM = inner.match(/<a:chOff\b([^>]*?)\/?>/i);
  const chExtM = inner.match(/<a:chExt\b([^>]*?)\/?>/i);
  let childSpace = null;
  if (chOffM && chExtM) {
    const co = parseAttrs(chOffM[1]);
    const ce = parseAttrs(chExtM[1]);
    const chX = Number(co.x);
    const chY = Number(co.y);
    const chCx = Number(ce.cx);
    const chCy = Number(ce.cy);
    if ([chX, chY, chCx, chCy].every(Number.isFinite) && chCx > 0 && chCy > 0) {
      childSpace = { chX, chY, chCx, chCy };
    }
  }
  return { x, y, cx, cy, childSpace };
}

function transformBox(box, grpTransform) {
  if (!box) return null;
  if (!grpTransform) {
    return { x: box.x, y: box.y, cx: box.cx, cy: box.cy, x2: box.x + box.cx, y2: box.y + box.cy };
  }
  const { x: gx, y: gy, cx: gcx, cy: gcy, chX, chY, chCx, chCy } = grpTransform;
  const sx = gcx / chCx;
  const sy = gcy / chCy;
  const nx = gx + (box.x - chX) * sx;
  const ny = gy + (box.y - chY) * sy;
  const ncx = box.cx * sx;
  const ncy = box.cy * sy;
  return { x: nx, y: ny, cx: ncx, cy: ncy, x2: nx + ncx, y2: ny + ncy };
}

function coversShape(backingBox, fgBox) {
  if (!backingBox || !fgBox || backingBox.cx <= 0 || backingBox.cy <= 0 || fgBox.cx <= 0 || fgBox.cy <= 0) {
    return false;
  }
  const mx = fgBox.x + fgBox.cx / 2;
  const my = fgBox.y + fgBox.cy / 2;
  const containsCenter = mx >= backingBox.x && mx <= backingBox.x2 && my >= backingBox.y && my <= backingBox.y2;
  const ix = Math.max(0, Math.min(backingBox.x2, fgBox.x2) - Math.max(backingBox.x, fgBox.x));
  const iy = Math.max(0, Math.min(backingBox.y2, fgBox.y2) - Math.max(backingBox.y, fgBox.y));
  const fgArea = fgBox.cx * fgBox.cy;
  const overlapRatio = fgArea > 0 ? (ix * iy) / fgArea : 0;
  return (containsCenter && overlapRatio >= 0.60) || overlapRatio >= 0.80;
}

function inspectChartXmlForRepair(chartPath, cXml) {
  const fails = [];
  if (!cXml) return { fails };

  // 1) stacked / percentStacked bar/column 图表禁止 dLblPos="outEnd"
  for (const tag of ['c:barChart', 'c:bar3DChart']) {
    for (const barChart of findElements(cXml, tag)) {
      const isStacked = /<c:grouping\b[^>]*val=["'](?:stacked|percentStacked)["']/i.test(barChart.inner);
      if (isStacked && /<c:dLblPos\b[^>]*val=["']outEnd["']/i.test(barChart.inner)) {
        fails.push({
          structural: true,
          sig: `chart-stacked-outEnd:${chartPath}`,
          msg: `${chartPath}: stacked/percentStacked 柱状/条形图包含 dLblPos="outEnd"（会触发 PowerPoint 文件修复）`,
        });
      }
    }
  }

  // 2) <c:crossesAt val="autoZero"/> 与非数值坐标轴属性
  for (const m of cXml.matchAll(/<c:crossesAt\b([^>]*?)\/?>/gi)) {
    const attrs = parseAttrs(m[1]);
    if (attrs.val !== undefined) {
      if (/^autoZero$/i.test(attrs.val)) {
        fails.push({
          structural: true,
          sig: `chart-crossesAt-autoZero:${chartPath}`,
          msg: `${chartPath}: 检测到非法 <c:crossesAt val="autoZero"/>（应改用 <c:crosses val="autoZero"/>）`,
        });
      } else if (!Number.isFinite(Number(attrs.val))) {
        fails.push({
          structural: true,
          sig: `chart-crossesAt-nonnum:${chartPath}:${attrs.val}`,
          msg: `${chartPath}: <c:crossesAt val="${attrs.val}"/> 必须为合法数值`,
        });
      }
    }
  }
  for (const m of cXml.matchAll(/<c:(min|max|majorUnit|minorUnit)\b([^>]*?)\/?>/gi)) {
    const attrs = parseAttrs(m[2]);
    if (attrs.val !== undefined && !Number.isFinite(Number(attrs.val))) {
      fails.push({
        structural: true,
        sig: `chart-axis-nonnum:${chartPath}:${m[1]}:${attrs.val}`,
        msg: `${chartPath}: 坐标轴属性 <c:${m[1]} val="${attrs.val}"/> 不是合法数值`,
      });
    }
  }

  // 3) 跨系列重复 <c:order>
  const seenOrders = new Set();
  for (const ser of findElements(cXml, 'c:ser')) {
    const ordM = ser.inner.match(/<c:order\b([^>]*?)\/?>/i);
    if (!ordM) continue;
    const val = parseAttrs(ordM[1]).val;
    if (val === undefined || val === '') continue;
    if (seenOrders.has(val)) {
      fails.push({
        structural: true,
        sig: `chart-dup-order:${chartPath}:${val}`,
        msg: `${chartPath}: 存在重复系列序号 <c:order val="${val}"/>（跨系列 order 必须唯一）`,
      });
    } else {
      seenOrders.add(val);
    }
  }

  // 4) <c:axId> 引用未声明坐标轴 / 组合双轴图有效坐标轴 < 2
  const plotArea = findElements(cXml, 'c:plotArea')[0];
  const plotInner = plotArea ? plotArea.inner : cXml;
  const declaredAxIds = new Set();
  for (const axTag of ['c:catAx', 'c:valAx', 'c:dateAx', 'c:serAx']) {
    for (const axEl of findElements(plotInner, axTag)) {
      const idEl = findDirectChildren(axEl.inner, new Set(['c:axId']))[0] || findElements(axEl.inner, 'c:axId')[0];
      if (idEl && idEl.attrs.val) declaredAxIds.add(idEl.attrs.val);
    }
  }

  const AXIS_CHART_TAGS = [
    'c:barChart',
    'c:bar3DChart',
    'c:lineChart',
    'c:line3DChart',
    'c:areaChart',
    'c:area3DChart',
    'c:scatterChart',
    'c:bubbleChart',
    'c:radarChart',
    'c:stockChart',
  ];
  const chartEls = [];
  for (const tag of AXIS_CHART_TAGS) {
    for (const el of findElements(plotInner, tag)) chartEls.push(el);
  }
  const isComboOrMultiAxis = chartEls.length >= 2 || declaredAxIds.size > 2;

  for (const chEl of chartEls) {
    const axRefs = findDirectChildren(chEl.inner, new Set(['c:axId']));
    const liveRefs = new Set();
    let hasUndeclared = false;
    for (const ref of axRefs) {
      const id = ref.attrs.val;
      if (!id) continue;
      if (!declaredAxIds.has(id)) {
        hasUndeclared = true;
        fails.push({
          structural: true,
          sig: `chart-undeclared-axId:${chartPath}:${id}`,
          msg: `${chartPath}: <${chEl.tag}> 中 <c:axId val="${id}"/> 引用了未声明坐标轴（PowerPoint 将静默丢弃图表）`,
        });
      } else {
        liveRefs.add(id);
      }
    }
    if ((isComboOrMultiAxis || axRefs.length > 0) && liveRefs.size < 2 && !hasUndeclared) {
      fails.push({
        structural: true,
        sig: `chart-live-axes-lt2:${chartPath}:${chEl.tag}`,
        msg: `${chartPath}: <${chEl.tag}> 仅关联 ${liveRefs.size} 条有效坐标轴（需 >= 2 条有效坐标轴，否则 PowerPoint 会静默丢弃图表）`,
      });
    } else if (isComboOrMultiAxis && liveRefs.size < 2 && hasUndeclared) {
      fails.push({
        structural: true,
        sig: `chart-combo-live-axes-lt2:${chartPath}:${chEl.tag}`,
        msg: `${chartPath}: 组合/双轴图 <${chEl.tag}> 有效坐标轴不足 2 条（当前 ${liveRefs.size} 条）`,
      });
    }
  }

  return { fails };
}

function inspectDrawingMlPartForRepair(partPath, xml, isTemplatePart = false) {
  const fails = [];
  if (!xml) return { fails };

  // 1) 非 6 位十六进制 <a:srgbClr>
  for (const m of xml.matchAll(/<a:srgbClr\b([^>]*?)\/?>/gi)) {
    const attrs = parseAttrs(m[1]);
    const val = attrs.val ?? '';
    if (!/^[0-9A-Fa-f]{6}$/.test(val)) {
      fails.push({
        structural: !isTemplatePart,
        sig: `srgbClr:${partPath}:${val}`,
        msg: `${partPath}: 非法 <a:srgbClr val="${val}"/>（必须为 6 位十六进制，不能写入主题色名、# 前缀或 8 位 RGBA）`,
      });
    }
  }

  // 2) 非法 <a:prstDash>
  for (const m of xml.matchAll(/<a:prstDash\b([^>]*?)\/?>/gi)) {
    const attrs = parseAttrs(m[1]);
    const val = attrs.val ?? '';
    if (!VALID_PRST_DASH.has(val)) {
      fails.push({
        structural: !isTemplatePart,
        sig: `prstDash:${partPath}:${val}`,
        msg: `${partPath}: 非法 <a:prstDash val="${val}"/>（不在 ECMA-376 标准枚举值内）`,
      });
    }
  }

  // 3) NaN / Infinity 坐标与渐变/边界参数
  for (const m of xml.matchAll(/<a:(off|ext|chOff|chExt)\b([^>]*?)\/?>/gi)) {
    const tag = m[1];
    const attrs = parseAttrs(m[2]);
    for (const [k, v] of Object.entries(attrs)) {
      if (['x', 'y', 'cx', 'cy'].includes(k)) {
        if (/NaN|Infinity/i.test(v) || !Number.isFinite(Number(v))) {
          fails.push({
            structural: true,
            sig: `bad-coord:${partPath}:${tag}:${k}:${v}`,
            msg: `${partPath}: <a:${tag} ${k}="${v}"/> 包含非法坐标（NaN/Infinity 或非数字）`,
          });
        }
      }
    }
  }
  for (const m of xml.matchAll(/\b(lim|pos)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const attrName = m[1];
    const val = m[2] ?? m[3] ?? '';
    if (/(?:^|[^A-Za-z])(?:NaN|Infinity)(?:$|[^A-Za-z])/i.test(val)) {
      fails.push({
        structural: true,
        sig: `bad-lim:${partPath}:${attrName}:${val}`,
        msg: `${partPath}: 属性 ${attrName}="${val}" 包含 NaN/Infinity（会触发 PowerPoint 损坏修复）`,
      });
    }
  }

  // 4) <a:tblPr> 内重复 <a:tableStyleId>
  for (const tblPr of findElements(xml, 'a:tblPr')) {
    const styleIds = findElements(tblPr.inner, 'a:tableStyleId');
    if (styleIds.length > 1) {
      fails.push({
        structural: true,
        sig: `dup-tableStyleId:${partPath}`,
        msg: `${partPath}: <a:tblPr> 包含 ${styleIds.length} 个重复 <a:tableStyleId>`,
      });
    }
  }

  // 5) 空 <p:txBody> 或 <p:nvGrpSpPr>
  for (const txBody of findElements(xml, 'p:txBody')) {
    if (txBody.selfClosing || !txBody.inner.trim() || !/<a:p(?:\s|>|\/)/i.test(txBody.inner)) {
      fails.push({
        structural: true,
        sig: `empty-txBody:${partPath}`,
        msg: `${partPath}: 检测到空 <p:txBody>（缺少必需的 <a:p> 节点，会触发 PowerPoint 修复）`,
      });
    }
  }
  for (const nvGrp of findElements(xml, 'p:nvGrpSpPr')) {
    if (nvGrp.selfClosing || !nvGrp.inner.trim() || !/<p:cNvPr\b/i.test(nvGrp.inner)) {
      fails.push({
        structural: true,
        sig: `empty-nvGrpSpPr:${partPath}`,
        msg: `${partPath}: 检测到空 <p:nvGrpSpPr>（缺少必需的 <p:cNvPr> 节点）`,
      });
    }
  }

  return { fails };
}

function collectPptxBaseline(origBuf) {
  const zip = openZip(origBuf);
  const themeEntry = zip.has('ppt/theme/theme1.xml')
    ? 'ppt/theme/theme1.xml'
    : zip.list().find((p) => /^ppt\/theme\/theme\d+\.xml$/i.test(p));
  const themeXml = themeEntry ? zip.getText(themeEntry) : null;
  const themeFonts = extractThemeFonts(themeXml);

  const themeFontWarns = new Set();
  for (const f of [
    themeFonts.majorLatin,
    themeFonts.majorEa,
    themeFonts.minorLatin,
    themeFonts.minorEa,
    themeFonts.majorHans,
    themeFonts.majorHant,
    themeFonts.minorHans,
    themeFonts.minorHant,
  ]) {
    if (!f) continue;
    if (isMacOsOnlyCjkFont(f)) themeFontWarns.add(`mac:${f.toLowerCase()}`);
    if (ZHONGSONG_RE.test(f)) themeFontWarns.add(`zhongsong:${f.toLowerCase()}`);
  }
  const themeHasEa = Boolean(
    (themeFonts.majorEa || themeFonts.majorHans) && (themeFonts.minorEa || themeFonts.minorHans),
  );
  if (!themeHasEa) themeFontWarns.add('theme-missing-ea');

  const templateSchemaSigs = new Set();
  const templateParts = zip
    .list()
    .filter((p) => /^ppt\/(?:theme|slideMasters|slideLayouts)\/[^/]+\.xml$/i.test(p));
  for (const part of templateParts) {
    const res = inspectDrawingMlPartForRepair(part, zip.getText(part) || '', true);
    for (const f of res.fails) {
      if (!f.structural) templateSchemaSigs.add(f.sig);
    }
  }

  const zipDirEntries = new Set(zip.list().filter((p) => p.endsWith('/')));
  const slideXmlSet = new Set();
  for (const p of zip.list().filter((x) => /^ppt\/slides\/slide\d+\.xml$/i.test(x))) {
    slideXmlSet.add(zip.getText(p) || '');
  }

  return {
    themeFontWarns,
    templateSchemaSigs,
    zipDirEntries,
    slideXmlSet,
  };
}

// ---------- PPTX 分析器 ----------

function analyzePptx(buf, options, baseline = null) {
  const zip = openZip(buf);
  const presXml = zip.getText('ppt/presentation.xml');
  if (!presXml) {
    throw new Error('缺少 ppt/presentation.xml，不是合法的 .pptx 演示文稿');
  }

  // 1) 画布尺寸
  const sldSzMatch = presXml.match(/<p:sldSz\b([^>]*?)\/?>/i);
  const sldSzAttrs = sldSzMatch ? parseAttrs(sldSzMatch[1]) : {};
  const slideW = Number(sldSzAttrs.cx) || 12192000;
  const slideH = Number(sldSzAttrs.cy) || 6858000;
  const hasSldSz = Boolean(sldSzMatch && Number(sldSzAttrs.cx) > 0 && Number(sldSzAttrs.cy) > 0);
  const slideHeightPt = slideH / EMU_PER_PT;
  const hasEmbeddedFonts = /<p:embeddedFontLst\b/i.test(presXml) || zip.list().some((p) => p.startsWith('ppt/fonts/'));

  // 2) 主题与母版
  const themeEntry = zip.has('ppt/theme/theme1.xml')
    ? 'ppt/theme/theme1.xml'
    : zip.list().find((p) => /^ppt\/theme\/theme\d+\.xml$/i.test(p));
  const themeXml = themeEntry ? zip.getText(themeEntry) : null;
  const schemeColors = parseClrScheme(themeXml);
  if (!schemeColors.lt1) schemeColors.lt1 = '#FFFFFF';
  if (!schemeColors.dk1) schemeColors.dk1 = '#000000';
  const themePaletteHexSet = new Set(Object.values(schemeColors).map((h) => h.toUpperCase()));
  const themeFonts = extractThemeFonts(themeXml);

  const masterEntry = zip.has('ppt/slideMasters/slideMaster1.xml')
    ? 'ppt/slideMasters/slideMaster1.xml'
    : zip.list().find((p) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/i.test(p));
  const masterXml = masterEntry ? zip.getText(masterEntry) : null;
  const masterClrMap = parseClrMap(masterXml);
  const masterBg = extractSlideBgInfo(masterXml, schemeColors, masterClrMap);

  const defaultBgHex = schemeColors[masterClrMap.bg1] || schemeColors.lt1 || '#FFFFFF';
  const defaultTxHex = schemeColors[masterClrMap.tx1] || schemeColors.dk1 || '#000000';
  const defaultBg = { kind: 'solid', color: parseColor(defaultBgHex), hex: defaultBgHex, source: `theme:${masterClrMap.bg1}(${defaultBgHex})` };
  const defaultTx = { color: parseColor(defaultTxHex), hex: defaultTxHex, source: `theme:${masterClrMap.tx1}(${defaultTxHex})` };

  // 3) 确定幻灯片顺序
  const presRels = parseRelsMap(zip.getText('ppt/_rels/presentation.xml.rels'));
  let slideEntries = [];
  const sldIdLst = findElements(presXml, 'p:sldIdLst')[0];
  if (sldIdLst) {
    for (const m of sldIdLst.inner.matchAll(/<p:sldId\b([^>]*?)\/?>/gi)) {
      const attrs = parseAttrs(m[1]);
      const rid = attrs['r:id'];
      const rel = rid ? presRels.get(rid) : null;
      if (rel) {
        const target = resolveRelPath('ppt', rel.target);
        if (zip.has(target)) slideEntries.push(target);
      }
    }
  }
  if (slideEntries.length === 0) {
    slideEntries = zip
      .list()
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => {
        const na = parseInt(a.match(/slide(\d+)\.xml$/i)[1], 10);
        const nb = parseInt(b.match(/slide(\d+)\.xml$/i)[1], 10);
        return na - nb;
      });
  }

  // 4) 收集图表 XML（3D 图表扫描 + Check 11 图表损坏校验）
  const chart3DHits = [];
  const ooxmlRepairFails = [];
  const ooxmlRepairWarns = [];
  let suppressedFromOriginal = 0;

  const chartEntries = zip.list().filter((p) => /^ppt\/charts\/chart\d+\.xml$/i.test(p));
  for (const ce of chartEntries) {
    const cXml = zip.getText(ce) || '';
    for (const m of cXml.matchAll(CHART_3D_RE)) {
      chart3DHits.push(`${ce}: <${m[1]}>`);
    }
    const cRepair = inspectChartXmlForRepair(ce, cXml);
    for (const item of cRepair.fails) ooxmlRepairFails.push(item.msg);
    const dRepair = inspectDrawingMlPartForRepair(ce, cXml, false);
    for (const item of dRepair.fails) ooxmlRepairFails.push(item.msg);
  }

  // 扫描主题/母版/版式部件的 DrawingML 修复规则（支持 --original 抑制模板继承的非结构项）
  const templateParts = zip
    .list()
    .filter((p) => /^ppt\/(?:theme|slideMasters|slideLayouts)\/[^/]+\.xml$/i.test(p));
  for (const part of templateParts) {
    const tRepair = inspectDrawingMlPartForRepair(part, zip.getText(part) || '', true);
    for (const item of tRepair.fails) {
      if (!item.structural && baseline && baseline.templateSchemaSigs.has(item.sig)) {
        suppressedFromOriginal += 1;
        continue;
      }
      ooxmlRepairFails.push(item.msg);
    }
  }

  // 检查 ZIP 目录条目（如 ppt/slides/）
  const zipDirEntries = zip.list().filter((p) => p.endsWith('/'));
  const newZipDirEntries = baseline
    ? zipDirEntries.filter((e) => !baseline.zipDirEntries.has(e))
    : zipDirEntries;
  if (baseline && zipDirEntries.length > newZipDirEntries.length) {
    suppressedFromOriginal += zipDirEntries.length - newZipDirEntries.length;
  }
  if (newZipDirEntries.length > 0) {
    ooxmlRepairWarns.push(
      `ZIP 归档含 ${newZipDirEntries.length} 条冗余目录项（如 ${newZipDirEntries.slice(0, 3).join(', ')}），建议打包时去除目录项以保证云端协同编辑兼容`,
    );
  }

  // 5) 遍历每页幻灯片
  const slides = [];
  const allFontFamilies = new Set();
  const simsunHits = [];
  const zhongsongWarns = [];
  const macOnlyFontHits = [];
  const missingEaSlides = [];
  const nonThemeColors = new Set();
  const cjkSpcWarns = [];
  const notesOwners = new Map();
  const tagsOwners = new Map();

  // 记录主题字体（含 <a:font script="Hans|Hant">）
  const themeFontItems = [
    { role: 'majorLatin', name: themeFonts.majorLatin },
    { role: 'majorEa', name: themeFonts.majorEa },
    { role: 'minorLatin', name: themeFonts.minorLatin },
    { role: 'minorEa', name: themeFonts.minorEa },
    { role: 'majorFont[Hans]', name: themeFonts.majorHans },
    { role: 'majorFont[Hant]', name: themeFonts.majorHant },
    { role: 'minorFont[Hans]', name: themeFonts.minorHans },
    { role: 'minorFont[Hant]', name: themeFonts.minorHant },
  ];
  for (const item of themeFontItems) {
    const f = item.name;
    if (!f) continue;
    allFontFamilies.add(f);
    if (SIMSUN_RE.test(f)) {
      simsunHits.push(`theme1.xml ${item.role} (${f})`);
    }
    if (ZHONGSONG_RE.test(f)) {
      if (baseline && baseline.themeFontWarns.has(`zhongsong:${f.toLowerCase()}`)) {
        suppressedFromOriginal += 1;
      } else {
        zhongsongWarns.push(`theme1.xml ${item.role} (${f})`);
      }
    }
    if (isMacOsOnlyCjkFont(f) && !hasEmbeddedFonts) {
      if (baseline && baseline.themeFontWarns.has(`mac:${f.toLowerCase()}`)) {
        suppressedFromOriginal += 1;
      } else {
        macOnlyFontHits.push(`theme1.xml ${item.role} (${f})`);
      }
    }
  }

  const themeHasEa = Boolean(
    (themeFonts.majorEa || themeFonts.majorHans) && (themeFonts.minorEa || themeFonts.minorHans),
  );

  for (let sIdx = 0; sIdx < slideEntries.length; sIdx += 1) {
    const slidePath = slideEntries[sIdx];
    const slideNum = sIdx + 1;
    const slideXml = zip.getText(slidePath) || '';
    const isUnchangedFromOriginal = Boolean(baseline && baseline.slideXmlSet.has(slideXml));

    // 也扫描内联在 slideXml 里的 3D 图表节点与 DrawingML 损坏项
    for (const m of slideXml.matchAll(CHART_3D_RE)) {
      chart3DHits.push(`第 ${slideNum} 页: <${m[1]}>`);
    }
    const slRepair = inspectDrawingMlPartForRepair(`第 ${slideNum} 页 (${slidePath})`, slideXml, false);
    for (const item of slRepair.fails) ooxmlRepairFails.push(item.msg);

    // 尝试查找该页对应的 slideLayout 背景、clrMapOvr 与关系校验
    let layoutBg = null;
    let layoutClrMap = masterClrMap;
    const slideFile = slidePath.split('/').pop();
    const slideRelsList = parseRelsList(zip.getText(`ppt/slides/_rels/${slideFile}.rels`));
    let slideLayoutRelCount = 0;
    for (const rel of slideRelsList) {
      const isLayout = rel.type.endsWith('/slideLayout') || /slideLayouts\/slideLayout/i.test(rel.target);
      if (isLayout) {
        slideLayoutRelCount += 1;
        if (slideLayoutRelCount === 1) {
          const layoutPath = resolveRelPath('ppt/slides', rel.target);
          const layoutXml = zip.getText(layoutPath);
          if (layoutXml) {
            layoutClrMap = parseClrMapOvr(layoutXml, masterClrMap);
            layoutBg = extractSlideBgInfo(layoutXml, schemeColors, layoutClrMap);
          }
        }
      }
      if (rel.type.endsWith('/notesSlide') || /notesSlides\/notesSlide/i.test(rel.target)) {
        const target = resolveRelPath('ppt/slides', rel.target);
        if (!notesOwners.has(target)) notesOwners.set(target, []);
        notesOwners.get(target).push(slideNum);
      }
      if (rel.type.endsWith('/tags') || /tags\/tag\d+\.xml/i.test(rel.target)) {
        const target = resolveRelPath('ppt/slides', rel.target);
        if (!tagsOwners.has(target)) tagsOwners.set(target, []);
        tagsOwners.get(target).push(slideNum);
      }
    }
    if (slideLayoutRelCount > 1) {
      ooxmlRepairFails.push(`第 ${slideNum} 页 (${slideFile}.rels) 存在 ${slideLayoutRelCount} 条重复 slideLayout 关系（每页仅允许 1 条）`);
    }

    const slideClrMap = parseClrMapOvr(slideXml, layoutClrMap);
    const slideDefaultBgHex = schemeColors[slideClrMap.bg1] || defaultBgHex;
    const slideDefaultTxHex = schemeColors[slideClrMap.tx1] || defaultTxHex;
    const slideDefaultBg = {
      kind: 'solid',
      color: parseColor(slideDefaultBgHex),
      hex: slideDefaultBgHex,
      source: `clrMap:${slideClrMap.bg1}(${slideDefaultBgHex})`,
    };
    const slideDefaultTx = {
      color: parseColor(slideDefaultTxHex),
      hex: slideDefaultTxHex,
      source: `clrMap:${slideClrMap.tx1}(${slideDefaultTxHex})`,
    };

    const slideBg = extractSlideBgInfo(slideXml, schemeColors, slideClrMap) || layoutBg || masterBg || slideDefaultBg;

    // 扫描该页非主题 srgbClr
    for (const m of slideXml.matchAll(/<a:srgbClr\b[^>]*val=["']([0-9A-Fa-f]{6})["']/gi)) {
      const hex = `#${m[1].toUpperCase()}`;
      if (!themePaletteHexSet.has(hex)) {
        nonThemeColors.add(hex);
      }
    }

    const shapes = [];
    let picCount = 0;
    let graphicFrameCount = 0;
    let slideExplicitEaFound = false;

    const parseTxBody = (txBodyInner, defaultInsets = { l: 91440, r: 91440, t: 45720, b: 45720 }) => {
      const runs = [];
      const paragraphs = [];
      const paragraphTexts = [];
      let bulletCount = 0;
      let insets = { ...defaultInsets };
      let autoFit = 'none';
      let fontScale = 1;
      let monoRuns = 0;
      let fontNamedRuns = 0;

      if (!txBodyInner) {
        return { runs, paragraphs, fullText: '', bulletCount, insets, autoFit, fontScale, isMonospace: false };
      }

      const bodyPr = findElements(txBodyInner, 'a:bodyPr')[0];
      if (bodyPr) {
        const ba = bodyPr.attrs;
        if (ba.lIns !== undefined && Number.isFinite(Number(ba.lIns))) insets.l = Number(ba.lIns);
        if (ba.rIns !== undefined && Number.isFinite(Number(ba.rIns))) insets.r = Number(ba.rIns);
        if (ba.tIns !== undefined && Number.isFinite(Number(ba.tIns))) insets.t = Number(ba.tIns);
        if (ba.bIns !== undefined && Number.isFinite(Number(ba.bIns))) insets.b = Number(ba.bIns);
        const normM = bodyPr.inner.match(/<a:normAutofit\b([^>]*?)\/?>/i);
        if (/<a:spAutoFit\b/i.test(bodyPr.inner)) autoFit = 'spAutoFit';
        else if (normM) {
          autoFit = 'normAutofit';
          const na = parseAttrs(normM[1]);
          if (na.fontScale !== undefined) {
            const fsVal = Number(na.fontScale);
            if (Number.isFinite(fsVal) && fsVal > 0) {
              fontScale = fsVal / 100000;
            }
          }
        }
      }

      const paras = findElements(txBodyInner, 'a:p');
      const nonEmptyParaInfos = [];

      for (const p of paras) {
        const pPr = findElements(p.inner, 'a:pPr')[0];
        const pPrInner = pPr ? pPr.inner : '';
        const pPrAttrs = pPr ? pPr.attrs : {};
        const hasBuNone = /<a:buNone\b/i.test(pPrInner);
        const hasExplicitBullet = !hasBuNone && /<a:(?:buChar|buAutoNum|buBlip)\b/i.test(pPrInner);
        const hasLvl = pPrAttrs.lvl !== undefined && !hasBuNone;

        const defRPr = pPr ? findElements(pPrInner, 'a:defRPr')[0] : null;
        const defSz = defRPr && defRPr.attrs.sz ? parseInt(defRPr.attrs.sz, 10) : null;
        const defFill = defRPr ? extractDirectSolidFillColor(defRPr.inner, schemeColors, slideClrMap) : null;

        let lnSpcMult = null;
        let lnSpcPts = null;
        const lnSpc = pPr ? findElements(pPrInner, 'a:lnSpc')[0] : null;
        if (lnSpc) {
          const pctM = lnSpc.inner.match(/<a:spcPct\b[^>]*val=["'](\d+)["']/i);
          const ptsM = lnSpc.inner.match(/<a:spcPts\b[^>]*val=["'](\d+)["']/i);
          if (pctM) lnSpcMult = parseInt(pctM[1], 10) / 100000;
          if (ptsM) lnSpcPts = parseInt(ptsM[1], 10) / 100;
        }
        const spcBef = pPr ? findElements(pPrInner, 'a:spcBef')[0] : null;
        const spcAft = pPr ? findElements(pPrInner, 'a:spcAft')[0] : null;
        const spcBefM = spcBef ? spcBef.inner.match(/<a:spcPts\b[^>]*val=["'](\d+)["']/i) : null;
        const spcAftM = spcAft ? spcAft.inner.match(/<a:spcPts\b[^>]*val=["'](\d+)["']/i) : null;
        const spcBefPt = spcBefM ? parseInt(spcBefM[1], 10) / 100 : 0;
        const spcAftPt = spcAftM ? parseInt(spcAftM[1], 10) / 100 : 0;

        const textUnits = findDirectChildren(p.inner, new Set(['a:r', 'a:fld', 'a:br']));
        let paraText = '';
        const segments = [];

        for (const unit of textUnits) {
          if (unit.tag === 'a:br') {
            segments.push({ br: true });
            continue;
          }
          const tNodes = findElements(unit.inner, 'a:t');
          const unitText = tNodes.map((t) => decodeXmlEntities(t.inner)).join('');
          if (!unitText) continue;
          paraText += unitText;

          const rPr = findElements(unit.inner, 'a:rPr')[0];
          const rSz = rPr && rPr.attrs.sz ? parseInt(rPr.attrs.sz, 10) : defSz;
          // 仅取 <a:rPr> 直接子元素 <a:solidFill>，避免误抓文字描边 <a:ln><a:solidFill>
          const rFill = (rPr ? extractDirectSolidFillColor(rPr.inner, schemeColors, slideClrMap) : null) || defFill;
          const latM = rPr ? rPr.inner.match(/<a:latin\b[^>]*typeface=["']([^"']*)["']/i) : null;
          const eaM = rPr ? rPr.inner.match(/<a:ea\b[^>]*typeface=["']([^"']*)["']/i) : null;
          const csM = rPr ? rPr.inner.match(/<a:cs\b[^>]*typeface=["']([^"']*)["']/i) : null;

          // CJK letter-spacing 检查（spc > 5% 字号）
          if (rPr && rPr.attrs.spc !== undefined && hasCjkText(unitText)) {
            const spc = Number(rPr.attrs.spc);
            const baseSz = rSz || 1800;
            if (Number.isFinite(spc) && spc > 0 && baseSz > 0 && spc / baseSz > 0.05) {
              cjkSpcWarns.push(
                `第 ${slideNum} 页中文字符间距过宽（spc=${(spc / 100).toFixed(1)}pt，占字号 ${((spc / baseSz) * 100).toFixed(1)}% > 5%）：「${snippet(unitText, 14)}」`,
              );
            }
          }

          const latFont = latM ? resolveThemeFontAlias(decodeXmlEntities(latM[1]).trim(), themeFonts) : '';
          const eaFont = eaM ? resolveThemeFontAlias(decodeXmlEntities(eaM[1]).trim(), themeFonts) : '';
          const csFont = csM ? resolveThemeFontAlias(decodeXmlEntities(csM[1]).trim(), themeFonts) : '';

          if (eaFont) slideExplicitEaFound = true;
          if (latFont) {
            fontNamedRuns += 1;
            if (MONOSPACE_FONT_RE.test(latFont)) monoRuns += 1;
          }
          for (const fn of [latFont, eaFont, csFont]) {
            if (!fn) continue;
            allFontFamilies.add(fn);
            if (SIMSUN_RE.test(fn)) simsunHits.push(`第 ${slideNum} 页 (${fn})`);
            if (ZHONGSONG_RE.test(fn) && !isUnchangedFromOriginal) zhongsongWarns.push(`第 ${slideNum} 页 (${fn})`);
            if (isMacOsOnlyCjkFont(fn) && !hasEmbeddedFonts && !isUnchangedFromOriginal) {
              macOnlyFontHits.push(`第 ${slideNum} 页 (${fn})`);
            }
          }

          const rawPt = rSz ? rSz / 100 : null;
          const pt = rawPt !== null ? rawPt * fontScale : null;
          runs.push({
            text: unitText,
            szHundredths: rSz,
            rawPt,
            pt,
            fontScale,
            fill: rFill,
            latFont,
            eaFont,
          });
          segments.push({ br: false, text: unitText, pt });
        }

        const trimmed = paraText.trim();
        if (trimmed) {
          paragraphTexts.push(trimmed);
          paragraphs.push({ text: trimmed, segments, lnSpcMult, lnSpcPts, spcBefPt, spcAftPt });
          const startsWithBulletGlyph = /^(?:[-•·▪▸–—*]|\d+[.)、])\s*/.test(trimmed);
          nonEmptyParaInfos.push({ trimmed, hasExplicitBullet, hasLvl, startsWithBulletGlyph });
        }
      }

      for (const pi of nonEmptyParaInfos) {
        if (
          pi.hasExplicitBullet ||
          pi.hasLvl ||
          (nonEmptyParaInfos.length >= 2 && pi.startsWithBulletGlyph)
        ) {
          bulletCount += 1;
        }
      }

      return {
        runs,
        paragraphs,
        fullText: paragraphTexts.join('\n').trim(),
        bulletCount,
        insets,
        autoFit,
        fontScale,
        isMonospace: fontNamedRuns > 0 && monoRuns / fontNamedRuns >= 0.6,
      };
    };

    const spTree = findElements(slideXml, 'p:spTree')[0];
    // 收集该页所有存活形状 ID，供 <p:timing> 孤立 spid 检查使用
    const liveShapeIds = new Set();
    if (spTree) {
      for (const m of spTree.inner.matchAll(/<p:cNvPr\b([^>]*?)\/?>/gi)) {
        const id = parseAttrs(m[1]).id;
        if (id) liveShapeIds.add(id);
      }
    }
    for (const timing of findElements(slideXml, 'p:timing')) {
      for (const m of timing.inner.matchAll(/<p:(spTgt|bldP|bldGraphic)\b([^>]*?)\/?>/gi)) {
        const spid = parseAttrs(m[2]).spid;
        if (spid && !liveShapeIds.has(spid)) {
          ooxmlRepairFails.push(
            `第 ${slideNum} 页 <p:timing> 中 <p:${m[1]} spid="${spid}"/> 指向已删除/不存在的形状（会触发 PowerPoint 修复）`,
          );
        }
      }
    }

    const walkContainer = (containerInner, grpTransform) => {
      const children = findDirectChildren(containerInner, new Set(['p:sp', 'p:pic', 'p:graphicFrame', 'p:grpSp', 'p:cxnSp']));
      for (const node of children) {
        if (node.tag === 'p:grpSp') {
          const grpSpPr = findElements(node.inner, 'p:grpSpPr')[0];
          const gx = grpSpPr ? extractXfrm(grpSpPr.inner) : null;
          let nextTransform = grpTransform;
          if (gx && gx.childSpace) {
            const transformed = transformBox(gx, grpTransform);
            nextTransform = {
              x: transformed.x,
              y: transformed.y,
              cx: transformed.cx,
              cy: transformed.cy,
              ...gx.childSpace,
            };
          }
          walkContainer(node.inner, nextTransform);
          continue;
        }

        if (node.tag === 'p:cxnSp') {
          const spPr = findElements(node.inner, 'p:spPr')[0];
          const box = transformBox(spPr ? extractXfrm(spPr.inner) : null, grpTransform);
          const hasOuterShadow = Boolean(spPr && /<a:outerShdw\b/i.test(spPr.inner));
          let lineFill = null;
          if (spPr) {
            const ln = findDirectChildren(spPr.inner, new Set(['a:ln']))[0];
            if (ln) lineFill = extractDirectSolidFillColor(ln.inner, schemeColors, slideClrMap);
          }
          shapes.push({
            kind: 'cxnSp',
            box,
            lineFill,
            hasOuterShadow,
            text: '',
            phType: '',
            runs: [],
            paragraphs: [],
            bulletCount: 0,
          });
          continue;
        }

        if (node.tag === 'p:pic') {
          picCount += 1;
          const spPr = findElements(node.inner, 'p:spPr')[0];
          const box = transformBox(spPr ? extractXfrm(spPr.inner) : null, grpTransform);
          const hasOuterShadow = Boolean(spPr && /<a:outerShdw\b/i.test(spPr.inner));
          shapes.push({ kind: 'pic', box, hasOuterShadow, text: '', phType: '', runs: [], paragraphs: [], bulletCount: 0 });
          continue;
        }

        if (node.tag === 'p:graphicFrame') {
          graphicFrameCount += 1;
          const xfrmBox = transformBox(extractXfrm(node.inner), grpTransform);
          const tblNode = findElements(node.inner, 'a:tbl')[0];
          let tableData = null;
          let frameText = '';
          const frameRuns = [];

          if (tblNode) {
            const gridCols = [...tblNode.inner.matchAll(/<a:gridCol\b[^>]*w=["'](\d+)["']/gi)].map((m) => Number(m[1]));
            const trNodes = findElements(tblNode.inner, 'a:tr');
            const cells = [];
            let maxCols = gridCols.length;
            const cellTexts = [];

            for (let rIdx = 0; rIdx < trNodes.length; rIdx += 1) {
              const tcNodes = findElements(trNodes[rIdx].inner, 'a:tc');
              if (tcNodes.length > maxCols) maxCols = tcNodes.length;
              for (let cIdx = 0; cIdx < tcNodes.length; cIdx += 1) {
                const tc = tcNodes[cIdx];
                const tcPr = findElements(tc.inner, 'a:tcPr')[0];
                // 仅取 <a:tcPr> 直接子元素 <a:solidFill>，避免把 <a:lnL>/<a:lnB> 边框色误当单元格背景色
                const cellFill = tcPr ? extractDirectSolidFillColor(tcPr.inner, schemeColors, slideClrMap) : null;
                const cellTxBody = findElements(tc.inner, 'a:txBody')[0];
                const parsed = parseTxBody(cellTxBody ? cellTxBody.inner : '', { l: 91440, r: 91440, t: 45720, b: 45720 });
                if (parsed.fullText) cellTexts.push(parsed.fullText);
                frameRuns.push(...parsed.runs);
                cells.push({
                  row: rIdx,
                  col: cIdx,
                  colWidthEmu: gridCols[cIdx] || (xfrmBox && maxCols > 0 ? xfrmBox.cx / maxCols : 0),
                  fill: cellFill,
                  text: parsed.fullText,
                  runs: parsed.runs,
                  isMonospace: parsed.isMonospace,
                });
              }
            }
            frameText = cellTexts.join(' ').trim();
            tableData = { rows: trNodes.length, cols: maxCols, gridCols, cells };
          } else {
            const textParts = [...node.inner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)].map((m) => decodeXmlEntities(m[1]));
            frameText = textParts.join(' ').trim();
          }

          shapes.push({
            kind: 'graphicFrame',
            box: xfrmBox,
            text: frameText,
            phType: '',
            runs: frameRuns,
            paragraphs: [],
            bulletCount: 0,
            tableData,
          });
          continue;
        }

        if (node.tag === 'p:sp') {
          const nvSpPr = findElements(node.inner, 'p:nvSpPr')[0];
          const phMatch = nvSpPr ? nvSpPr.inner.match(/<p:ph\b([^>]*?)\/?>/i) : null;
          const phType = phMatch ? (parseAttrs(phMatch[1]).type || 'body') : '';
          const spNameMatch = nvSpPr ? nvSpPr.inner.match(/<p:cNvPr\b([^>]*?)\/?>/i) : null;
          const spName = spNameMatch ? (parseAttrs(spNameMatch[1]).name || '') : '';

          const spPr = findElements(node.inner, 'p:spPr')[0];
          const rawBox = spPr ? extractXfrm(spPr.inner) : null;
          const box = transformBox(rawBox, grpTransform);
          const prstM = spPr ? spPr.inner.match(/<a:prstGeom\b[^>]*prst=["']([^"']+)["']/i) : null;
          const prstGeom = prstM ? prstM[1] : '';
          const hasOuterShadow = Boolean(spPr && /<a:outerShdw\b/i.test(spPr.inner));

          // 区分形状自身填充（禁止把 <a:ln><a:solidFill> 误当形状底色；兼容 gradFill/blipFill 与 <p:style><a:fillRef>）
          let shapeFill = null;
          let shapeFillKind = 'none';
          let hasExplicitNoFill = false;
          let lineFill = null;
          if (spPr) {
            const spPrChildren = findDirectChildren(
              spPr.inner,
              new Set(['a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:noFill', 'a:ln']),
            );
            for (const ch of spPrChildren) {
              if (ch.tag === 'a:solidFill') {
                shapeFill = resolveOoxmlColorNode(ch.inner, schemeColors, slideClrMap);
                if (shapeFill) shapeFillKind = 'solid';
              } else if (ch.tag === 'a:gradFill') {
                shapeFillKind = 'gradient';
              } else if (ch.tag === 'a:blipFill') {
                shapeFillKind = 'image';
              } else if (ch.tag === 'a:pattFill') {
                shapeFillKind = 'pattern';
              } else if (ch.tag === 'a:noFill') {
                hasExplicitNoFill = true;
              } else if (ch.tag === 'a:ln') {
                lineFill = extractDirectSolidFillColor(ch.inner, schemeColors, slideClrMap);
              }
            }
          }

          if (!hasExplicitNoFill && shapeFillKind === 'none') {
            const styleNode = findDirectChildren(node.inner, new Set(['p:style']))[0];
            if (styleNode) {
              const fillRef = findDirectChildren(styleNode.inner, new Set(['a:fillRef']))[0];
              if (fillRef && fillRef.attrs.idx && fillRef.attrs.idx !== '0') {
                const refColor = resolveOoxmlColorNode(fillRef.inner, schemeColors, slideClrMap);
                if (refColor) {
                  shapeFill = refColor;
                  shapeFillKind = 'solid';
                }
              }
            }
          }

          const txBody = findElements(node.inner, 'p:txBody')[0];
          const parsed = parseTxBody(txBody ? txBody.inner : '');

          shapes.push({
            kind: 'sp',
            name: spName,
            phType,
            prstGeom,
            box,
            shapeFill,
            shapeFillKind,
            lineFill,
            hasOuterShadow,
            text: parsed.fullText,
            runs: parsed.runs,
            paragraphs: parsed.paragraphs,
            insets: parsed.insets,
            autoFit: parsed.autoFit,
            fontScale: parsed.fontScale,
            isMonospace: parsed.isMonospace,
            bulletCount: parsed.bulletCount,
            backingBgInfo: null,
            backingContainer: null,
            overlaidTexts: [],
          });
        }
      }
    };

    if (spTree) walkContainer(spTree.inner, null);

    // 按 spTree z-order 为透明文本框回溯底层填充矩形/容器/底图（解决 python-pptx/PptxGenJS 叠层）
    const slideArea = slideW * slideH;
    for (let i = 0; i < shapes.length; i += 1) {
      const sh = shapes[i];
      if (sh.kind !== 'sp' || !sh.text || !sh.box || sh.shapeFillKind !== 'none') continue;
      for (let j = i - 1; j >= 0; j -= 1) {
        const bgSh = shapes[j];
        if (!bgSh.box || !coversShape(bgSh.box, sh.box)) continue;
        const bgAreaRatio = slideArea > 0 ? (bgSh.box.cx * bgSh.box.cy) / slideArea : 0;

        if (!sh.backingContainer && bgSh.kind === 'sp' && !bgSh.text && (bgSh.shapeFillKind !== 'none' || bgSh.lineFill) && bgAreaRatio < 0.85) {
          sh.backingContainer = bgSh;
          bgSh.overlaidTexts.push(sh);
        }

        if (!sh.backingBgInfo) {
          if (bgSh.kind === 'pic') {
            sh.backingBgInfo = { kind: 'image', color: null, hex: null, source: 'backing:pic' };
            break;
          }
          if (bgSh.kind === 'sp') {
            if (bgSh.shapeFillKind === 'gradient' || bgSh.shapeFillKind === 'image' || bgSh.shapeFillKind === 'pattern') {
              sh.backingBgInfo = { kind: bgSh.shapeFillKind, color: null, hex: null, source: `backing:${bgSh.shapeFillKind}` };
              break;
            }
            if (bgSh.shapeFillKind === 'solid' && bgSh.shapeFill) {
              if (bgSh.shapeFill.color.a < 1) {
                if (slideBg.kind === 'solid') {
                  const baseRgb = slideBg.color.a < 1 ? composite(slideBg.color, { r: 255, g: 255, b: 255, a: 1 }) : slideBg.color;
                  const comp = composite(bgSh.shapeFill.color, baseRgb);
                  sh.backingBgInfo = { kind: 'solid', color: comp, hex: normalizeRgbHex(comp), source: bgSh.shapeFill.source };
                } else {
                  sh.backingBgInfo = { kind: slideBg.kind, color: null, hex: null, source: 'backing:alpha-over-nonsolid' };
                }
              } else {
                sh.backingBgInfo = { kind: 'solid', color: bgSh.shapeFill.color, hex: bgSh.shapeFill.hex, source: bgSh.shapeFill.source };
              }
              break;
            }
          }
        }
      }
    }

    // 统计纯矢量图形元素数（不含空白占位框与全幅背景矩形），防止纯矢量图示页被误判空白
    let vectorVisualCount = 0;
    for (const sh of shapes) {
      if (sh.kind === 'cxnSp' && sh.box && sh.box.cx + sh.box.cy > 0) {
        vectorVisualCount += 1;
      } else if (sh.kind === 'sp' && !sh.phType && sh.box && sh.box.cx > 0 && sh.box.cy > 0) {
        const ratio = slideArea > 0 ? (sh.box.cx * sh.box.cy) / slideArea : 0;
        if (ratio < 0.90 && (sh.shapeFillKind !== 'none' || sh.lineFill)) {
          vectorVisualCount += 1;
        }
      }
    }

    const allSlideText = shapes.map((s) => s.text).filter(Boolean).join('\n');
    const isAppendix = /@slide-appendix/i.test(allSlideText) || /<!--\s*@slide-appendix\s*-->/i.test(slideXml);
    if (hasCjkText(allSlideText) && !themeHasEa && !slideExplicitEaFound) {
      if (baseline && baseline.themeFontWarns.has('theme-missing-ea') && isUnchangedFromOriginal) {
        suppressedFromOriginal += 1;
      } else {
        missingEaSlides.push(slideNum);
      }
    }

    slides.push({
      slideNum,
      path: slidePath,
      bg: slideBg,
      defaultTx: slideDefaultTx,
      shapes,
      picCount,
      graphicFrameCount,
      vectorVisualCount,
      text: allSlideText,
      isAppendix,
    });
  }

  // 检查多页共享同一 notesSlide 或 <p:tags> 部件
  for (const [target, owners] of notesOwners.entries()) {
    if (owners.length > 1) {
      ooxmlRepairFails.push(`多页幻灯片（第 ${owners.join('、')} 页）共享同一备注部件 ${target}（会触发 PowerPoint 文件修复）`);
    }
  }
  for (const [target, owners] of tagsOwners.entries()) {
    if (owners.length > 1) {
      ooxmlRepairFails.push(`多页幻灯片（第 ${owners.join('、')} 页）共享同一标签部件 ${target}（会触发 PowerPoint 文件修复）`);
    }
  }

  // ---------- 执行 11 项检查 ----------
  const checks = [];

  // Check 1: aspect-ratio
  {
    const ratio = slideW / slideH;
    const widthIn = slideW / EMU_PER_INCH;
    const heightIn = slideH / EMU_PER_INCH;
    const is16x9 = Math.abs(ratio - 16 / 9) <= 0.03;
    const is4x3 = Math.abs(ratio - 4 / 3) <= 0.03;
    if (!hasSldSz) {
      checks.push(makeCheck('aspect-ratio', '1. 画布比例', 'fail', 'ppt/presentation.xml 缺少 <p:sldSz> 画布尺寸定义'));
    } else if (is16x9) {
      const isLegacy10 = widthIn < 11.5;
      if (isLegacy10) {
        checks.push(
          makeCheck(
            'aspect-ratio',
            '1. 画布比例',
            'warn',
            `检测到旧版 16:9 窄画布（${widthIn.toFixed(2)}×${heightIn.toFixed(2)} in / ${slideW}×${slideH} EMU），推荐切至标准宽屏 13.333×7.5 in（12192000×6858000 EMU / LAYOUT_WIDE）；字号已按 %H 归一化`,
          ),
        );
      } else {
        checks.push(
          makeCheck(
            'aspect-ratio',
            '1. 画布比例',
            'pass',
            `16:9 标准宽屏画布（${widthIn.toFixed(3)}×${heightIn.toFixed(2)} in / ${(slideW / EMU_PER_PT).toFixed(0)}×${slideHeightPt.toFixed(0)} pt）`,
          ),
        );
      }
    } else if (is4x3 && options.allow43) {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          'pass',
          `4:3 画布（${widthIn.toFixed(2)}×${heightIn.toFixed(2)} in，已通过 --allow-4-3 豁免）`,
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          'fail',
          `画布比例为 ${ratio.toFixed(2)}:1（${widthIn.toFixed(2)}×${heightIn.toFixed(2)} in），规范要求 16:9 宽屏（若确需 4:3 请传入 --allow-4-3）`,
        ),
      );
    }
  }

  // Check 2: cjk-font-safety
  {
    const uniqueSimsun = [...new Set(simsunHits)];
    const uniqueZhongsong = [...new Set(zhongsongWarns)];
    const uniqueMacOnly = [...new Set(macOnlyFontHits)];
    const details = [];
    if (uniqueSimsun.length > 0) {
      details.push(`禁用宋体假粗体：${uniqueSimsun.slice(0, 6).join('；')}`);
    }
    if (uniqueZhongsong.length > 0) {
      details.push(`单字重华文中宋/STZhongsong 易触发粗体假粗体（建议改用多字重思源宋体/Noto Serif SC 或无衬线）：${uniqueZhongsong.slice(0, 6).join('；')}`);
    }
    if (missingEaSlides.length > 0) {
      details.push(`缺少东亚字体 <a:ea> 声明（主题与对应页均未显式声明）：第 ${missingEaSlides.slice(0, 8).join('、')} 页`);
    }
    if (uniqueMacOnly.length > 0) {
      details.push(`macOS 私有字体未嵌入（Windows 上将发生不可控回退）：${uniqueMacOnly.slice(0, 6).join('；')}`);
    }

    if (uniqueSimsun.length > 0) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'fail',
          `检测到 SimSun/NSimSun/宋体（共 ${uniqueSimsun.length} 处，含主题 Hans/Hant 映射），Windows 无真实粗体会导致标题模糊假粗体`,
          details,
        ),
      );
    } else if (uniqueZhongsong.length > 0 || missingEaSlides.length > 0 || uniqueMacOnly.length > 0) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'warn',
          `存在跨端 CJK 字体隐患（华文中宋 ${uniqueZhongsong.length} 处，缺失 a:ea ${missingEaSlides.length} 页，macOS 专属字体 ${uniqueMacOnly.length} 处）`,
          details,
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'pass',
          `无 SimSun/华文中宋假粗体隐患，且东亚字体（a:ea/Hans）与跨端字栈声明完整`,
        ),
      );
    }
  }

  // 辅助判断：是否为页脚/页码/Source 溯源标注框（修复 JS \b 不匹配中文与 © 的问题）
  const isFooterOrMetaShape = (sh) => {
    if (['ftr', 'sldNum', 'dt'].includes(sh.phType)) return true;
    if (!sh.box) return false;
    const inBottomStrip = sh.box.y >= 0.85 * slideH && sh.box.cy <= 0.14 * slideH;
    const txt = sh.text.trim();
    const looksLikeMeta =
      /^\d+(?:\s*\/\s*\d+)?$/.test(txt) ||
      /^(?:(?:source|copyright|confidential)\b|来源|注[：:\s]|参考|©)/i.test(txt) ||
      (txt.length <= 28 && sh.runs.every((r) => !r.pt || r.pt * (REF_HEIGHT_PT / slideHeightPt) <= 14));
    return inBottomStrip && looksLikeMeta;
  };

  // Check 3: font-size-floor (%H 归一化，覆盖 normAutofit fontScale 缩放后真实字号与 <a:tbl> 表格单元格)
  {
    const microFails = [];
    const bodyBelowFloor = [];
    const tableMinPt = Math.min(options.minBodyPt, 14);
    const fmtRunPt = (r) =>
      r.fontScale && r.fontScale < 0.999 && r.rawPt
        ? `${r.rawPt.toFixed(1)}pt×${Math.round(r.fontScale * 100)}%=${r.pt.toFixed(1)}pt`
        : `${r.pt.toFixed(1)}pt`;

    for (const sl of slides) {
      for (const sh of sl.shapes) {
        if (sh.kind === 'sp' && sh.text) {
          const isMeta = isFooterOrMetaShape(sh);
          for (const r of sh.runs) {
            if (!r.pt || !r.text.trim()) continue;
            const pctH = (r.pt / slideHeightPt) * 100;
            const equivPt = r.pt * (REF_HEIGHT_PT / slideHeightPt);
            if (equivPt < 10 - 0.01) {
              microFails.push(
                `第 ${sl.slideNum} 页「${snippet(r.text, 16)}」${fmtRunPt(r)}（折合标准画布 ${equivPt.toFixed(1)}pt / ${pctH.toFixed(2)}%H < 10pt 硬底线）`,
              );
            } else if (!isMeta && equivPt < options.minBodyPt - 0.01) {
              bodyBelowFloor.push(
                `第 ${sl.slideNum} 页「${snippet(r.text, 16)}」${fmtRunPt(r)}（折合 ${equivPt.toFixed(1)}pt / ${pctH.toFixed(2)}%H < 正文底线 ${options.minBodyPt}pt）`,
              );
            }
          }
        } else if (sh.kind === 'graphicFrame' && sh.tableData) {
          for (const cell of sh.tableData.cells) {
            for (const r of cell.runs) {
              if (!r.pt || !r.text.trim()) continue;
              const pctH = (r.pt / slideHeightPt) * 100;
              const equivPt = r.pt * (REF_HEIGHT_PT / slideHeightPt);
              if (equivPt < 10 - 0.01) {
                microFails.push(
                  `第 ${sl.slideNum} 页表格(${cell.row + 1},${cell.col + 1})「${snippet(r.text, 14)}」${fmtRunPt(r)}（折合 ${equivPt.toFixed(1)}pt / ${pctH.toFixed(2)}%H < 10pt 硬底线）`,
                );
              } else if (equivPt < tableMinPt - 0.01) {
                bodyBelowFloor.push(
                  `第 ${sl.slideNum} 页表格(${cell.row + 1},${cell.col + 1})「${snippet(r.text, 14)}」${fmtRunPt(r)}（折合 ${equivPt.toFixed(1)}pt < 表格底线 ${tableMinPt}pt）`,
                );
              }
            }
          }
        }
      }
    }

    if (microFails.length > 0) {
      checks.push(
        makeCheck(
          'font-size-floor',
          '3. %H 归一化字号底线',
          'fail',
          `检测到 ${microFails.length} 处 < 10pt（< 1.85%H）微缩字${bodyBelowFloor.length ? `，另有 ${bodyBelowFloor.length} 处低于正文/表格底线` : ''}`,
          [...microFails.slice(0, 6), ...bodyBelowFloor.slice(0, 4)],
        ),
      );
    } else if (bodyBelowFloor.length > 0) {
      const status = options.mode === 'projection' ? 'fail' : 'warn';
      checks.push(
        makeCheck(
          'font-size-floor',
          '3. %H 归一化字号底线',
          status,
          `${options.mode === 'projection' ? '投屏模式下' : '屏显模式下'}检测到 ${bodyBelowFloor.length} 处非页脚正文/表格字低于底线（正文 >= ${options.minBodyPt}pt，表格 >= ${tableMinPt}pt）`,
          bodyBelowFloor.slice(0, 8),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'font-size-floor',
          '3. %H 归一化字号底线',
          'pass',
          `全部文本框（含 normAutofit 缩放）与表格字号符合 %H 归一化底线（微缩字 >= 10pt，正文 >= ${options.minBodyPt}pt，表格 >= ${tableMinPt}pt）`,
        ),
      );
    }
  }

  // Check 4: contrast-projection (复用 ./contrast.mjs；支持 z-order 底层填充/fillRef、gradFill/pic 转 WARN、p:clrMapOvr 与 cxnSp 框线)
  {
    const textMin = options.mode === 'projection' ? 5.5 : 4.5;
    const advisoryTarget = options.mode === 'projection' ? 7.0 : null;
    const nonTextMin = 3.0;
    const contrastFails = [];
    const contrastWarns = [];
    let evaluatedCount = 0;

    // 4a) 主题基线 tx1 on bg1
    const baseRatio = contrastRatio(defaultTx.color, defaultBg.color);
    evaluatedCount += 1;
    if (baseRatio < textMin) {
      contrastFails.push(`主题默认文字 ${defaultTx.hex} on ${defaultBg.hex} 对比度 ${baseRatio.toFixed(2)}:1 < ${textMin}:1`);
    } else if (advisoryTarget && Number(baseRatio.toFixed(2)) < advisoryTarget) {
      contrastWarns.push(`主题默认文字 ${defaultTx.hex} on ${defaultBg.hex} 对比度 ${baseRatio.toFixed(2)}:1（亮室投影建议 >= 7.0:1）`);
    }

    // 4b) 逐页文本、表格与框线（含 p:cxnSp）
    const seenPairs = new Set();
    const seenNonSolidWarns = new Set();
    for (const sl of slides) {
      const slBgIsSolid = sl.bg.kind === 'solid' && Boolean(sl.bg.color);
      const slBgRgb = slBgIsSolid
        ? sl.bg.color.a < 1
          ? composite(sl.bg.color, { r: 255, g: 255, b: 255, a: 1 })
          : sl.bg.color
        : null;
      const slDefaultTx = sl.defaultTx || defaultTx;

      for (const sh of sl.shapes) {
        if (sh.kind === 'graphicFrame' && sh.tableData) {
          for (const cell of sh.tableData.cells) {
            let cellBg = null;
            if (cell.fill) {
              if (cell.fill.color.a < 1 && !slBgRgb) {
                cellBg = null;
              } else {
                cellBg = cell.fill.color.a < 1 ? composite(cell.fill.color, slBgRgb) : cell.fill.color;
              }
            } else {
              cellBg = slBgRgb;
            }
            if (!cellBg) {
              const wKey = `${sl.slideNum}|TBL-NONSOLID|${sl.bg.source}`;
              if (cell.runs.some((r) => r.text.trim()) && !seenNonSolidWarns.has(wKey)) {
                seenNonSolidWarns.add(wKey);
                contrastWarns.push(`第 ${sl.slideNum} 页表格位于渐变/图片背景（${sl.bg.source}）之上，请通过门禁 B 渲染图人工核查对比度`);
              }
              continue;
            }
            const cellBgHex = normalizeRgbHex(cellBg);
            for (const r of cell.runs) {
              if (!r.text.trim()) continue;
              const fgObj = r.fill || slDefaultTx;
              const fgRgb = fgObj.color.a < 1 ? composite(fgObj.color, cellBg) : fgObj.color;
              const fgHex = normalizeRgbHex(fgRgb);
              const pairKey = `${sl.slideNum}|TBL|${fgHex}|${cellBgHex}`;
              if (seenPairs.has(pairKey)) continue;
              seenPairs.add(pairKey);

              const ratio = contrastRatio(fgRgb, cellBg);
              evaluatedCount += 1;
              if (ratio < textMin) {
                contrastFails.push(
                  `第 ${sl.slideNum} 页表格「${snippet(r.text, 14)}」${fgHex} on ${cellBgHex} = ${ratio.toFixed(2)}:1（要求 >= ${textMin.toFixed(1)}:1）`,
                );
              } else if (advisoryTarget && Number(ratio.toFixed(2)) < advisoryTarget) {
                contrastWarns.push(
                  `第 ${sl.slideNum} 页表格「${snippet(r.text, 14)}」${fgHex} on ${cellBgHex} = ${ratio.toFixed(2)}:1（亮室投影建议 >= 7.0:1）`,
                );
              }
            }
          }
          continue;
        }

        if (sh.kind === 'cxnSp') {
          if (sh.lineFill && slBgRgb) {
            const lnRgb = sh.lineFill.color.a < 1 ? composite(sh.lineFill.color, slBgRgb) : sh.lineFill.color;
            const lnHex = normalizeRgbHex(lnRgb);
            const slBgHex = normalizeRgbHex(slBgRgb);
            const lnKey = `${sl.slideNum}|CXN|${lnHex}|${slBgHex}`;
            if (!seenPairs.has(lnKey)) {
              seenPairs.add(lnKey);
              const ratio = contrastRatio(lnRgb, slBgRgb);
              evaluatedCount += 1;
              if (ratio < nonTextMin) {
                contrastFails.push(
                  `第 ${sl.slideNum} 页连接线/分隔线 ${lnHex} on ${slBgHex} = ${ratio.toFixed(2)}:1（非文字要求 >= ${nonTextMin.toFixed(1)}:1）`,
                );
              }
            }
          }
          continue;
        }

        if (sh.kind !== 'sp') continue;

        let effectiveBg = null;
        let nonSolidSource = null;
        if (sh.shapeFillKind === 'solid' && sh.shapeFill) {
          if (sh.shapeFill.color.a < 1 && !slBgRgb) {
            nonSolidSource = sl.bg.source;
          } else {
            effectiveBg = sh.shapeFill.color.a < 1 ? composite(sh.shapeFill.color, slBgRgb) : sh.shapeFill.color;
          }
        } else if (sh.shapeFillKind !== 'none') {
          nonSolidSource = `shape:${sh.shapeFillKind}`;
        } else if (sh.backingBgInfo) {
          if (sh.backingBgInfo.kind === 'solid' && sh.backingBgInfo.color) {
            effectiveBg = sh.backingBgInfo.color;
          } else {
            nonSolidSource = sh.backingBgInfo.source;
          }
        } else if (slBgRgb) {
          effectiveBg = slBgRgb;
        } else {
          nonSolidSource = sl.bg.source;
        }

        // 检查文字对比度
        if (nonSolidSource) {
          if (sh.runs.some((r) => r.text.trim())) {
            const wKey = `${sl.slideNum}|NONSOLID|${nonSolidSource}`;
            if (!seenNonSolidWarns.has(wKey)) {
              seenNonSolidWarns.add(wKey);
              contrastWarns.push(
                `第 ${sl.slideNum} 页文字「${snippet(sh.text, 14)}」位于渐变/图片背景（${nonSolidSource}）之上，静态无法精确算对比度，请通过门禁 B 渲染图核查 >= 7:1`,
              );
            }
          }
        } else if (effectiveBg) {
          const effectiveBgHex = normalizeRgbHex(effectiveBg);
          for (const r of sh.runs) {
            if (!r.text.trim()) continue;
            const fgObj = r.fill || slDefaultTx;
            const fgRgb = fgObj.color.a < 1 ? composite(fgObj.color, effectiveBg) : fgObj.color;
            const fgHex = normalizeRgbHex(fgRgb);
            const pairKey = `${sl.slideNum}|T|${fgHex}|${effectiveBgHex}`;
            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);

            const ratio = contrastRatio(fgRgb, effectiveBg);
            evaluatedCount += 1;
            if (ratio < textMin) {
              contrastFails.push(
                `第 ${sl.slideNum} 页文字「${snippet(r.text, 14)}」${fgHex} on ${effectiveBgHex} = ${ratio.toFixed(2)}:1（要求 >= ${textMin.toFixed(1)}:1）`,
              );
            } else if (advisoryTarget && Number(ratio.toFixed(2)) < advisoryTarget) {
              contrastWarns.push(
                `第 ${sl.slideNum} 页文字「${snippet(r.text, 14)}」${fgHex} on ${effectiveBgHex} = ${ratio.toFixed(2)}:1（处于亮室投影边缘区，建议 >= 7.0:1）`,
              );
            }
          }
        }

        // 检查显式边框线（非文字 >= 3.0:1）
        if (sh.lineFill) {
          const lineBgRgb = sh.backingBgInfo?.kind === 'solid' && sh.backingBgInfo.color ? sh.backingBgInfo.color : slBgRgb;
          if (lineBgRgb) {
            const lnRgb = sh.lineFill.color.a < 1 ? composite(sh.lineFill.color, lineBgRgb) : sh.lineFill.color;
            const lnHex = normalizeRgbHex(lnRgb);
            const bgHex = normalizeRgbHex(lineBgRgb);
            const lnKey = `${sl.slideNum}|L|${lnHex}|${bgHex}`;
            if (!seenPairs.has(lnKey)) {
              seenPairs.add(lnKey);
              const ratio = contrastRatio(lnRgb, lineBgRgb);
              evaluatedCount += 1;
              if (ratio < nonTextMin) {
                contrastFails.push(
                  `第 ${sl.slideNum} 页图形框线 ${lnHex} on ${bgHex} = ${ratio.toFixed(2)}:1（非文字要求 >= ${nonTextMin.toFixed(1)}:1）`,
                );
              }
            }
          }
        }
      }
    }

    if (contrastFails.length > 0) {
      checks.push(
        makeCheck(
          'contrast-projection',
          '4. 投影/屏显对比度',
          'fail',
          `共测 ${evaluatedCount} 组色彩对，${contrastFails.length} 组未达 ${options.mode} 模式底线（文字 >= ${textMin}:1，非文字 >= ${nonTextMin}:1）`,
          [...contrastFails.slice(0, 6), ...contrastWarns.slice(0, 4)],
        ),
      );
    } else if (contrastWarns.length > 0) {
      checks.push(
        makeCheck(
          'contrast-projection',
          '4. 投影/屏显对比度',
          'warn',
          `共测 ${evaluatedCount} 组实色对均达硬底线 >= ${textMin}:1，另有 ${contrastWarns.length} 处亮室边缘区或渐变/图片背景待门禁 B 复核`,
          contrastWarns.slice(0, 6),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'contrast-projection',
          '4. 投影/屏显对比度',
          'pass',
          `共测 ${evaluatedCount} 组色彩对全部达标（${options.mode} 模式${advisoryTarget ? '，均 >= 7.0:1 亮室安全余量' : ` >= ${textMin}:1`}）`,
        ),
      );
    }
  }

  // Check 5: safe-zone-margin (对齐 GUIDE.md：外缘 4.5% / 0.60 in 与底部 10% 遮挡带；含 p:graphicFrame 表格/图表越界)
  {
    const tol = EMU_PER_PT; // 1pt 浮点容差
    const edgeMarginX = 0.045 * slideW;
    const edgeMarginY = 0.045 * slideH;
    const bottomDangerY = 0.90 * slideH;
    const oobFails = [];
    const safeWarns = [];

    for (const sl of slides) {
      for (const sh of sl.shapes) {
        if (!sh.box || sh.box.cx <= 0 || sh.box.cy <= 0) continue;
        const { x, y, x2, y2 } = sh.box;
        const label = sh.text ? `「${snippet(sh.text, 16)}」` : sh.name || sh.kind;

        // 严格越出画布边界
        if (x < -tol || y < -tol || x2 > slideW + tol || y2 > slideH + tol) {
          oobFails.push(
            `第 ${sl.slideNum} 页元素 ${label} 越出画布边界（x=${(x / slideW * 100).toFixed(1)}%..${(x2 / slideW * 100).toFixed(1)}%, y=${(y / slideH * 100).toFixed(1)}%..${(y2 / slideH * 100).toFixed(1)}%）`,
          );
          continue;
        }

        // 仅对有文本的核心内容框检查外缘 4.5% (0.60 in) 与底部 10% 危险带（豁免中英文页脚/页码）
        if (sh.kind === 'sp' && sh.text && !isFooterOrMetaShape(sh)) {
          if (x < edgeMarginX || x2 > slideW - edgeMarginX || y < edgeMarginY) {
            safeWarns.push(`第 ${sl.slideNum} 页文本 ${label} 进入画布外缘 4.5%（0.60 in）过扫风险区`);
          }
          if (y2 > bottomDangerY) {
            safeWarns.push(
              `第 ${sl.slideNum} 页核心文本 ${label} 底边落入底部 10% 遮挡危险带（y2=${(y2 / slideH * 100).toFixed(1)}%）`,
            );
          }
        }
      }
    }

    if (oobFails.length > 0) {
      checks.push(
        makeCheck(
          'safe-zone-margin',
          '5. 安全区与画布溢出',
          'fail',
          `发现 ${oobFails.length} 处元素越出画布边界${safeWarns.length ? `，另有 ${safeWarns.length} 处侵入安全区` : ''}`,
          [...oobFails.slice(0, 6), ...safeWarns.slice(0, 4)],
        ),
      );
    } else if (safeWarns.length > 0) {
      checks.push(
        makeCheck(
          'safe-zone-margin',
          '5. 安全区与画布溢出',
          'warn',
          `无画布越界，但 ${safeWarns.length} 处核心文本侵入外缘 4.5%（0.60 in）或底部 10% 遮挡带`,
          safeWarns.slice(0, 8),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'safe-zone-margin',
          '5. 安全区与画布溢出',
          'pass',
          '全部元素位于画布内，核心文本严守外缘 4.5%（0.60 in）与底部 10% 安全区',
        ),
      );
    }
  }

  // Check 6: text-overlap-heuristic (文本框垂直爆框估算 + 透明文本框叠底色容器判定 + 表格窄列折断 + AABB 重叠检测)
  {
    const overflowFails = [];
    const overflowWarns = [];
    const tableWrapWarns = [];
    const overlaps = [];
    const minIx = 0.008 * slideW;
    const minIy = 0.008 * slideH;

    for (const sl of slides) {
      const textBoxes = sl.shapes.filter((sh) => sh.kind === 'sp' && sh.text && sh.box && sh.box.cx > 0 && sh.box.cy > 0);

      // 6a) 固定高度文本框/卡片（含底层填充容器）垂直溢出启发式估算
      for (const sh of textBoxes) {
        if (sh.autoFit === 'spAutoFit' || isFooterOrMetaShape(sh)) continue;
        let overrideBoxHpt = null;
        if (sh.backingContainer && sh.backingContainer.box) {
          const clampedEmu = Math.min(sh.box.y2, sh.backingContainer.box.y2) - sh.box.y;
          if (clampedEmu > 0) {
            overrideBoxHpt = Math.min(sh.box.cy, clampedEmu) / EMU_PER_PT;
          }
        }
        const m = estimateTextBoxMetrics(sh, slideHeightPt, overrideBoxHpt);
        if (!m) continue;
        const isBounded = Boolean(sh.shapeFillKind !== 'none' || sh.lineFill || sh.backingContainer);
        if (isBounded) {
          if ((m.totalLines >= 2 && m.rawRatio > 1.25) || m.rawRatio > 1.40) {
            overflowFails.push(
              `第 ${sl.slideNum} 页容器疑似严重垂直爆框（估算文本高 ${m.estHeightPt.toFixed(0)}pt vs 容器高 ${m.boxHpt.toFixed(0)}pt，约 ${m.totalLines} 行）：「${snippet(sh.text, 20)}」`,
            );
          } else if (m.totalLines >= 2 && m.availRatio > 1.08) {
            overflowWarns.push(
              `第 ${sl.slideNum} 页容器文本偏紧/接近压边（估算高 ${m.estHeightPt.toFixed(0)}pt vs 可用高 ${m.availHpt.toFixed(0)}pt，约 ${m.totalLines} 行）：「${snippet(sh.text, 20)}」`,
            );
          }
        } else if (m.totalLines >= 2 && m.rawRatio > 1.25) {
          overflowWarns.push(
            `第 ${sl.slideNum} 页无框多行文本高度超出预设框高（估算 ${m.estHeightPt.toFixed(0)}pt vs 框高 ${m.boxHpt.toFixed(0)}pt）：「${snippet(sh.text, 20)}」`,
          );
        }
      }

      // 6b) 表格带负号连续数值窄列折断检测
      for (const sh of sl.shapes) {
        if (sh.kind !== 'graphicFrame' || !sh.tableData) continue;
        for (const cell of sh.tableData.cells) {
          if (!cell.colWidthEmu || !SIGNED_NUM_SERIES_RE.test(cell.text)) continue;
          const cellPt = cell.runs.find((r) => r.pt)?.pt || 14;
          const availCellWpt = Math.max(cell.colWidthEmu / EMU_PER_PT - 14.4, 24);
          const estW = estimateRunVisualWidthPt(cell.text, cellPt);
          if (estW > availCellWpt * 1.02) {
            tableWrapWarns.push(
              `第 ${sl.slideNum} 页表格(${cell.row + 1},${cell.col + 1})列宽偏窄（估宽 ${estW.toFixed(0)}pt > 列宽 ${availCellWpt.toFixed(0)}pt），带负号数值易折断：「${snippet(cell.text, 20)}」`,
            );
          }
        }
      }

      // 6c) 同页文本框 AABB 重叠检测
      for (let i = 0; i < textBoxes.length; i += 1) {
        for (let j = i + 1; j < textBoxes.length; j += 1) {
          const a = textBoxes[i].box;
          const b = textBoxes[j].box;
          const ix = Math.min(a.x2, b.x2) - Math.max(a.x, b.x);
          const iy = Math.min(a.y2, b.y2) - Math.max(a.y, b.y);
          if (ix <= minIx || iy <= minIy) continue;
          const interArea = ix * iy;
          const minArea = Math.min(a.cx * a.cy, b.cx * b.cy);
          const ratio = minArea > 0 ? interArea / minArea : 0;
          if (ratio > 0.05) {
            overlaps.push(
              `第 ${sl.slideNum} 页文本框重叠（重叠占比 ${(ratio * 100).toFixed(0)}%）：「${snippet(textBoxes[i].text, 14)}」与「${snippet(textBoxes[j].text, 14)}」`,
            );
          }
        }
      }
    }

    if (overflowFails.length > 0) {
      checks.push(
        makeCheck(
          'text-overlap-heuristic',
          '6. 文本框溢出与重叠检测',
          'fail',
          `检测到 ${overflowFails.length} 处容器严重垂直爆框（估算高 > 1.25× 框高）${overflowWarns.length || tableWrapWarns.length || overlaps.length ? `，另有 ${overflowWarns.length} 处偏紧、${tableWrapWarns.length} 处窄表数值风险、${overlaps.length} 对框重叠` : ''}`,
          [...overflowFails.slice(0, 6), ...overflowWarns.slice(0, 3), ...tableWrapWarns.slice(0, 2), ...overlaps.slice(0, 2)],
        ),
      );
    } else if (overflowWarns.length > 0 || tableWrapWarns.length > 0 || overlaps.length > 0) {
      checks.push(
        makeCheck(
          'text-overlap-heuristic',
          '6. 文本框溢出与重叠检测',
          'warn',
          `无严重爆框，但存在潜在排版风险（容器偏紧 ${overflowWarns.length}、表格窄列折断 ${tableWrapWarns.length}、框重叠 ${overlaps.length}）`,
          [...overflowWarns.slice(0, 4), ...tableWrapWarns.slice(0, 3), ...overlaps.slice(0, 4)],
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'text-overlap-heuristic',
          '6. 文本框溢出与重叠检测',
          'pass',
          '文本框垂直容积充足、表格列宽无负号折断风险且同页无显著 AABB 重叠',
        ),
      );
    }
  }

  // Check 7: slide-density (要点 <= 5 条，表格 <= 5 行[含表头] × 4 列[投屏推荐]/5 列上限，与 GUIDE.md 100% 对齐)
  {
    const failWords = Math.round(options.maxWords * 1.5);
    const maxColsStrict = options.mode === 'projection' ? 4 : 5;
    const densityFails = [];
    const densityWarns = [];
    let skippedAppendix = 0;

    for (const sl of slides) {
      if (sl.isAppendix) {
        skippedAppendix += 1;
        continue;
      }
      const counts = countWordsAndCjk(sl.text);
      const bullets = sl.shapes.reduce((acc, sh) => acc + (sh.bulletCount || 0), 0);
      if (counts.total > failWords) {
        densityFails.push(`第 ${sl.slideNum} 页文字过多：${counts.total} 词/字（中 ${counts.cjk} + 英数 ${counts.latin}，超出硬上限 ${failWords}）`);
      } else if (counts.total > options.maxWords) {
        densityWarns.push(`第 ${sl.slideNum} 页信息偏密：${counts.total} 词/字（建议 <= ${options.maxWords}）`);
      }
      if (bullets > 5) {
        densityWarns.push(`第 ${sl.slideNum} 页项目符号过多：${bullets} 条（建议 <= 5 条）`);
      }
      for (const sh of sl.shapes) {
        if (sh.kind === 'graphicFrame' && sh.tableData) {
          if (sh.tableData.rows > 5 || sh.tableData.cols > 5) {
            densityWarns.push(
              `第 ${sl.slideNum} 页主流程表格偏密（${sh.tableData.rows} 行 × ${sh.tableData.cols} 列，规范要求 <= 5 行(含表头) × 4–5 列，大表请移入附录）`,
            );
          } else if (sh.tableData.cols > maxColsStrict) {
            densityWarns.push(
              `第 ${sl.slideNum} 页主流程表格列数偏多（${sh.tableData.rows} 行 × ${sh.tableData.cols} 列，现场投屏推荐 <= 5 行(含表头) × 4 列，上限 5 列）`,
            );
          }
        }
      }
    }

    if (densityFails.length > 0) {
      checks.push(
        makeCheck(
          'slide-density',
          '7. 单页信息密度',
          'fail',
          `${densityFails.length} 页字数严重超载（> ${failWords} 词/字），请拆分页面或移入附录`,
          [...densityFails, ...densityWarns].slice(0, 8),
        ),
      );
    } else if (densityWarns.length > 0) {
      checks.push(
        makeCheck(
          'slide-density',
          '7. 单页信息密度',
          'warn',
          `${densityWarns.length} 处单页字数（> ${options.maxWords}）、要点（> 5 条）或表格行列偏密`,
          densityWarns.slice(0, 8),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'slide-density',
          '7. 单页信息密度',
          'pass',
          `共检 ${slides.length - skippedAppendix} 页主内容${skippedAppendix ? `（豁免 ${skippedAppendix} 页附录）` : ''}，单页字数、要点数（<= 5）与表格规模（<= 5 行含表头 × 4–5 列）均在预算内`,
        ),
      );
    }
  }

  // Check 8: anti-slop-and-projector (Emoji / 3D 图表 / 装饰投影含 p:pic / 色块叠硬框 / 叠层卡片墙占比 / 空心卡 / 原始下标与文件前缀)
  {
    const emojiHits = [];
    const underlineWarns = [];
    const dividerShadowHits = [];
    const picShadowHits = [];
    const shapeShadowSlides = new Set();
    let shapeShadowCount = 0;
    const fillAndStrokeHits = [];
    const hollowCardHits = [];
    const rawNotationHits = [];
    let bodySlideCount = 0;
    let cardHeavySlideCount = 0;
    const slideArea = slideW * slideH;

    for (const sl of slides) {
      const slBgHex = sl.bg.hex;
      const titleBoxes = [];
      const thinBars = [];
      let textCardsOnSlide = 0;
      let largeCardAreaOnSlide = 0;

      for (const sh of sl.shapes) {
        if (sh.kind === 'cxnSp') {
          if (sh.hasOuterShadow) {
            dividerShadowHits.push(`第 ${sl.slideNum} 页分隔线/连接线含 <a:outerShdw> 投影`);
          }
          continue;
        }
        if (sh.kind === 'pic') {
          if (sh.hasOuterShadow) {
            picShadowHits.push(`第 ${sl.slideNum} 页图片/截图框含 <a:outerShdw> 装饰投影`);
          }
          continue;
        }
        if (sh.kind !== 'sp') continue;

        const shArea = sh.box && sh.box.cx > 0 && sh.box.cy > 0 ? sh.box.cx * sh.box.cy : 0;
        const areaRatio = slideArea > 0 ? shArea / slideArea : 0;
        const isThinDivider = Boolean(
          sh.box && !sh.text && (sh.box.cy <= 0.014 * slideH || sh.box.cx <= 0.014 * slideW),
        );

        // 投影滥用检测
        if (sh.hasOuterShadow) {
          if (isThinDivider) {
            dividerShadowHits.push(`第 ${sl.slideNum} 页细分隔线含 <a:outerShdw> 装饰投影`);
          } else {
            shapeShadowCount += 1;
            shapeShadowSlides.add(sl.slideNum);
          }
        }

        // 色块填充 + 硬边框双叠检测（跳过极小图标与满出血背景）
        if (sh.shapeFillKind !== 'none' && sh.lineFill && areaRatio >= 0.008 && areaRatio <= 0.85) {
          fillAndStrokeHits.push(
            `第 ${sl.slideNum} 页「${snippet(sh.text || sh.name || '图形', 14)}」同时含实色填充与描边边框`,
          );
        }

        const isDistinctCardGeom = Boolean(
          (sh.shapeFillKind !== 'none' || sh.lineFill) &&
          sh.box &&
          areaRatio >= 0.02 &&
          areaRatio <= 0.45 &&
          sh.box.cy >= 0.065 * slideH &&
          ((sh.shapeFill && sh.shapeFill.hex !== slBgHex) ||
            sh.shapeFillKind === 'gradient' ||
            sh.shapeFillKind === 'image' ||
            sh.lineFill ||
            sh.hasOuterShadow),
        );

        if (sh.text) {
          const emojis = extractEmojis(sh.text);
          if (emojis.length > 0) {
            emojiHits.push(`第 ${sl.slideNum} 页「${snippet(sh.text, 16)}」含彩色 Emoji：${emojis.join(' ')}`);
          }

          // 原始 ASCII 下标与文件名前缀泄露（跳过等宽代码框）
          if (!sh.isMonospace) {
            const leaks = findRawNotationLeaks(sh.text);
            if (leaks.subs.length > 0) {
              rawNotationHits.push(`第 ${sl.slideNum} 页含原始 ASCII 下标 ${leaks.subs.slice(0, 3).join('/')}（请改用真实上下标）`);
            }
            if (leaks.prefixes.length > 0) {
              rawNotationHits.push(`第 ${sl.slideNum} 页含原始文件名前缀「${leaks.prefixes[0]}」`);
            }
          }

          if (['title', 'ctrTitle'].includes(sh.phType) || (sh.box && sh.box.y < 0.25 * slideH && sh.runs.some((r) => r.pt && r.pt >= 24))) {
            if (sh.box) titleBoxes.push(sh);
          }

          // 带自身填充的文本卡片识别与空心巨卡检测
          if (isDistinctCardGeom && sh.shapeFillKind !== 'none') {
            textCardsOnSlide += 1;
            largeCardAreaOnSlide += areaRatio;
            if (areaRatio >= 0.10) {
              const m = estimateTextBoxMetrics(sh, slideHeightPt);
              const wc = countWordsAndCjk(sh.text).total;
              if (m && m.availRatio < 0.30 && wc <= 28) {
                hollowCardHits.push(
                  `第 ${sl.slideNum} 页超大空心卡片（占画布 ${(areaRatio * 100).toFixed(0)}%，仅 ${wc} 词/字）：「${snippet(sh.text, 16)}」`,
                );
              }
            }
          }
        } else if (isDistinctCardGeom && sh.overlaidTexts && sh.overlaidTexts.length > 0) {
          // 底层无文本填充/描边矩形 + 上方透明文本框组卡（计入卡片墙与空心卡检测）
          textCardsOnSlide += 1;
          largeCardAreaOnSlide += areaRatio;
          if (areaRatio >= 0.10) {
            let combinedEstHpt = 0;
            let combinedWc = 0;
            for (const ov of sh.overlaidTexts) {
              const m = estimateTextBoxMetrics(ov, slideHeightPt);
              if (m) combinedEstHpt += m.estHeightPt;
              combinedWc += countWordsAndCjk(ov.text).total;
            }
            const cardAvailHpt = Math.max((sh.box.cy / EMU_PER_PT) * 0.85, 1);
            if (combinedEstHpt / cardAvailHpt < 0.30 && combinedWc <= 28) {
              hollowCardHits.push(
                `第 ${sl.slideNum} 页超大空心卡片（叠层占画布 ${(areaRatio * 100).toFixed(0)}%，仅 ${combinedWc} 词/字）：「${snippet(sh.overlaidTexts[0].text, 16)}」`,
              );
            }
          }
        } else if (sh.box && sh.shapeFill && sh.box.cy > 0 && sh.box.cy <= 0.015 * slideH && sh.box.cx >= 0.04 * slideW && sh.box.cx <= 0.35 * slideW) {
          thinBars.push(sh);
        }
      }

      if (sl.slideNum > 1 && !sl.isAppendix) {
        bodySlideCount += 1;
        if (textCardsOnSlide >= 3 || (textCardsOnSlide >= 2 && largeCardAreaOnSlide >= 0.45)) {
          cardHeavySlideCount += 1;
        }
      }

      // 检测紧贴标题正下方的短装饰强调条
      for (const bar of thinBars) {
        const nearTitle = titleBoxes.some(
          (t) => bar.box.y >= t.box.y2 - 0.02 * slideH && bar.box.y <= t.box.y2 + 0.04 * slideH && Math.abs(bar.box.x - t.box.x) < 0.08 * slideW,
        );
        if (nearTitle) {
          underlineWarns.push(`第 ${sl.slideNum} 页标题下方检测到短装饰强调下划线（易显 AI 模板味）`);
        }
      }
    }

    const fails = [];
    if (emojiHits.length > 0) fails.push(...emojiHits.slice(0, 6));
    if (chart3DHits.length > 0) fails.push(...chart3DHits.slice(0, 6).map((h) => `禁用 3D 图表 XML：${h}`));

    const warns = [...underlineWarns];
    if (dividerShadowHits.length > 0) {
      warns.push(`分隔线/细线投影违规（${dividerShadowHits.length} 处）：${dividerShadowHits[0]}`);
    }
    if (picShadowHits.length > 0) {
      warns.push(`图片/截图框投影违规（${picShadowHits.length} 处，普通截图框禁止加默认投影）：${picShadowHits[0]}`);
    }
    if (shapeShadowCount >= 6 || shapeShadowSlides.size >= 3) {
      warns.push(`全套扁平卡片/框体投影滥用（共 ${shapeShadowCount} 处分布于 ${shapeShadowSlides.size} 页），建议归零默认投影`);
    }
    if (fillAndStrokeHits.length >= 3) {
      warns.push(`色块填充与描边边框双重叠套（${fillAndStrokeHits.length} 处，色块与边框应二选一）：${fillAndStrokeHits.slice(0, 2).join('；')}`);
    }
    if (bodySlideCount >= 5 && cardHeavySlideCount / bodySlideCount > 0.50) {
      warns.push(
        `AI 味 2.0 卡片墙占比偏高：${cardHeavySlideCount}/${bodySlideCount} 页正文（${Math.round((cardHeavySlideCount / bodySlideCount) * 100)}% > 50%）依赖多张填充卡片，建议至少半数正文页改用无框正排版式`,
      );
    }
    if (hollowCardHits.length >= 3) {
      warns.push(`检测到 ${hollowCardHits.length} 处超大空心卡片：${hollowCardHits.slice(0, 2).join('；')}`);
    }
    if (rawNotationHits.length > 0) {
      warns.push(...rawNotationHits.slice(0, 3));
    }

    if (fails.length > 0) {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价、去卡片化与投影安全',
          'fail',
          `命中硬禁项：彩色 Emoji ${emojiHits.length} 处，3D 图表 ${chart3DHits.length} 处${warns.length ? `；另有 ${warns.length} 项样式提醒` : ''}`,
          [...fails, ...warns].slice(0, 10),
        ),
      );
    } else if (warns.length > 0) {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价、去卡片化与投影安全',
          'warn',
          `无 Emoji/3D 图表，但检测到 ${warns.length} 类 AI 模板味/投影/符号卫生提醒`,
          warns.slice(0, 10),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价、去卡片化与投影安全',
          'pass',
          '无 Emoji/3D 图表、无投影滥用与色块叠框、卡片占比合规且无原始符号泄露',
        ),
      );
    }
  }

  // Check 9: style-sprawl
  {
    const fontList = [...allFontFamilies];
    const extraColors = [...nonThemeColors];
    const sprawlWarns = [];
    if (fontList.length > 3) {
      sprawlWarns.push(`字体家族过多（${fontList.length} 族 > 3）：${fontList.join(', ')}`);
    }
    if (extraColors.length > 8) {
      sprawlWarns.push(`非主题散装 RGB 颜色过多（${extraColors.length} 种 > 8）：${extraColors.slice(0, 10).join(', ')}`);
    }
    if (sprawlWarns.length > 0) {
      checks.push(
        makeCheck(
          'style-sprawl',
          '9. 样式蔓延控制',
          'warn',
          `检测到视觉系统发散（字体 ${fontList.length} 族，非主题色 ${extraColors.length} 种）`,
          sprawlWarns,
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'style-sprawl',
          '9. 样式蔓延控制',
          'pass',
          `字色收敛良好（字体 ${fontList.length} 族 <= 3，非主题色 ${extraColors.length} 种 <= 8）`,
        ),
      );
    }
  }

  // Check 10: placeholders-and-blanks (跳过等宽代码框防误报，不把纯矢量 <p:sp> 图示页误判空白)
  {
    const placeholderFails = [];
    const blankFails = [];
    const fakeStatWarns = [];

    for (const sl of slides) {
      const hasText = sl.text.trim().length > 0;
      const hasVisual = sl.picCount > 0 || sl.graphicFrameCount > 0 || sl.vectorVisualCount > 0;
      if (!hasText && !hasVisual) {
        blankFails.push(`第 ${sl.slideNum} 页为空白页（无文字、无图片/图表且无矢量图形元素）`);
        continue;
      }
      const proseParts = [];
      const monoParts = [];
      for (const sh of sl.shapes) {
        if (sh.kind === 'sp' && sh.text) {
          if (sh.isMonospace) monoParts.push(sh.text);
          else proseParts.push(sh.text);
        } else if (sh.kind === 'graphicFrame' && sh.tableData) {
          for (const cell of sh.tableData.cells) {
            if (!cell.text) continue;
            if (cell.isMonospace) monoParts.push(cell.text);
            else proseParts.push(cell.text);
          }
        } else if (sh.kind === 'graphicFrame' && sh.text) {
          proseParts.push(sh.text);
        }
      }
      const proseText = proseParts.join('\n');
      const pHits = findPlaceholders(proseText, 'pptx');
      // 等宽代码框仅拦显式文本占位符，跳过下划线/双下划线与原始公式防误报
      const monoText = monoParts.join('\n');
      if (monoText) {
        for (const p of PLACEHOLDER_REGEXES.slice(0, 6)) {
          if (p.re.test(monoText) && !pHits.includes(p.label)) pHits.push(p.label);
        }
      }
      if (pHits.length > 0) {
        placeholderFails.push(`第 ${sl.slideNum} 页残留占位符：${pHits.join('、')}`);
      }
      const fHits = findFakeStats(proseText);
      if (fHits.length > 0) {
        fakeStatWarns.push(`第 ${sl.slideNum} 页含疑似虚构/套话指标：${fHits.join('、')}（请核实并附数据来源 Source）`);
      }
    }

    if (placeholderFails.length > 0 || blankFails.length > 0) {
      checks.push(
        makeCheck(
          'placeholders-and-blanks',
          '10. 占位符与空白页',
          'fail',
          `发现占位符残留 ${placeholderFails.length} 页、空白页 ${blankFails.length} 页`,
          [...placeholderFails, ...blankFails, ...fakeStatWarns].slice(0, 8),
        ),
      );
    } else if (fakeStatWarns.length > 0) {
      checks.push(
        makeCheck(
          'placeholders-and-blanks',
          '10. 占位符与空白页',
          'warn',
          `无占位符或空白页，但检测到 ${fakeStatWarns.length} 处疑似套话/虚构指标`,
          fakeStatWarns.slice(0, 6),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'placeholders-and-blanks',
          '10. 占位符与空白页',
          'pass',
          `共 ${slides.length} 页均无占位符残留、无虚假指标套话且无意外空白页`,
        ),
      );
    }
  }

  // Check 11: ooxml-repair-safety (PowerPoint 静默损坏 / 文件修复预防)
  {
    const uniqueRepairFails = [...new Set(ooxmlRepairFails)];
    const uniqueRepairWarns = [...new Set([...ooxmlRepairWarns, ...cjkSpcWarns])];
    const suppressedNote = suppressedFromOriginal > 0 ? `（已按 --original 基线抑制 ${suppressedFromOriginal} 项模板固有提示）` : '';

    if (uniqueRepairFails.length > 0) {
      checks.push(
        makeCheck(
          'ooxml-repair-safety',
          '11. OOXML 文件修复与损坏预防',
          'fail',
          `检测到 ${uniqueRepairFails.length} 处 PowerPoint 静默损坏/修复触发隐患${uniqueRepairWarns.length ? `，另有 ${uniqueRepairWarns.length} 项包结构/字距提醒` : ''}${suppressedNote}`,
          [...uniqueRepairFails.slice(0, 8), ...uniqueRepairWarns.slice(0, 4)],
        ),
      );
    } else if (uniqueRepairWarns.length > 0) {
      checks.push(
        makeCheck(
          'ooxml-repair-safety',
          '11. OOXML 文件修复与损坏预防',
          'warn',
          `无 PowerPoint 修复硬隐患，但存在 ${uniqueRepairWarns.length} 项包结构或中文宽字距提醒${suppressedNote}`,
          uniqueRepairWarns.slice(0, 8),
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'ooxml-repair-safety',
          '11. OOXML 文件修复与损坏预防',
          'pass',
          `图表结构、DrawingML 属性、包关系与动画目标全部通过 PowerPoint 防修复校验${suppressedNote}`,
        ),
      );
    }
  }

  return {
    format: 'pptx',
    stats: {
      slides: slides.length,
      canvas: `${(slideW / EMU_PER_INCH).toFixed(3)}x${(slideH / EMU_PER_INCH).toFixed(2)} in`,
      fonts: allFontFamilies.size,
      nonThemeColors: nonThemeColors.size,
      suppressedFromOriginal,
    },
    checks,
  };
}

// ---------- HTML / Markdown 共享 CSS 体检辅助 ----------

function extractCssFontFamilies(css, vars) {
  const declarations = [];
  const primarySet = new Set();
  const simsunHits = [];
  const zhongsongWarns = [];
  const macWithoutFallback = [];

  for (const blk of readBlocks(css)) {
    for (const [prop, rawVal] of Object.entries(blk.decls)) {
      if (prop.toLowerCase() !== 'font-family' && !/^--[\w-]*(?:font|sans|serif|mono)/i.test(prop)) continue;
      let val = rawVal.replace(/\s*!important\s*$/i, '').trim();
      const varM = val.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/);
      if (varM) {
        val = vars[varM[1]] || varM[2] || '';
      }
      if (!val) continue;
      declarations.push({ selector: blk.selector, prop, val });

      const parts = val
        .split(',')
        .map((p) => p.trim().replace(/^["']|["']$/g, '').trim())
        .filter(Boolean);

      for (const p of parts) {
        if (SIMSUN_RE.test(p)) simsunHits.push(`${blk.selector} { ${prop}: ${p} }`);
      }

      const zm = val.match(ZHONGSONG_RE);
      if (zm && !MULTI_WEIGHT_SERIF_RE.test(val.slice(0, zm.index))) {
        zhongsongWarns.push(`${blk.selector} { ${prop}: ${val} }`);
      }

      const firstReal = parts.find((p) => !GENERIC_CSS_FONTS.has(p.toLowerCase()));
      if (firstReal) primarySet.add(firstReal);

      const hasMacOnly = parts.some((p) => isMacOsOnlyCjkFont(p));
      const hasCrossCjk = parts.some((p) => isCrossPlatformCjkFont(p));
      if (hasMacOnly && !hasCrossCjk) {
        macWithoutFallback.push(`${blk.selector} { ${prop}: ${val} }`);
      }
    }
  }

  return { declarations, primarySet, simsunHits, zhongsongWarns, macWithoutFallback };
}

function detectHtmlStageHeight(css, js = '') {
  const combined = `${css}\n${js}`;
  if (/(?:height\s*:\s*1080px|1920\s*[x×,]\s*1080|height\s*:\s*1080\b)/i.test(combined)) return 1080;
  if (/(?:height\s*:\s*720px|1280\s*[x×,]\s*720|height\s*:\s*720\b)/i.test(combined)) return 720;
  if (/(?:height\s*:\s*540px|960\s*[x×,]\s*540)/i.test(combined)) return 540;
  return 720;
}

function resolveCssLengthPx(rawVal, vars, rootFontPx = 16, stageH = 720, depth = 0) {
  if (!rawVal || depth > 6) return null;
  let val = rawVal.replace(/\s*!important\s*$/i, '').trim();
  const varM = val.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/);
  if (varM) {
    const inner = vars[varM[1]] ?? varM[2];
    return inner ? resolveCssLengthPx(inner, vars, rootFontPx, stageH, depth + 1) : null;
  }
  const pxM = val.match(/^(\d+(?:\.\d+)?)px$/i);
  if (pxM) return { px: parseFloat(pxM[1]), raw: val, isHalfPx: /\.\d+px$/i.test(val) };
  const ptM = val.match(/^(\d+(?:\.\d+)?)pt$/i);
  if (ptM) return { px: parseFloat(ptM[1]) * (96 / 72), raw: val, isHalfPx: false };
  const remM = val.match(/^(\d+(?:\.\d+)?)rem$/i);
  if (remM) return { px: parseFloat(remM[1]) * rootFontPx, raw: val, isHalfPx: false };
  const vhM = val.match(/^(\d+(?:\.\d+)?)vh$/i);
  if (vhM) return { px: (parseFloat(vhM[1]) / 100) * stageH, raw: val, isHalfPx: false };
  return null;
}

function runCssFontSizeCheck(css, htmlForInline, vars, stageH, options) {
  const blocks = readBlocks(css);
  let rootFontPx = 16;
  for (const b of blocks) {
    if (b.context.length === 0 && (b.selector === ':root' || b.selector === 'html') && b.decls['font-size']) {
      const m = b.decls['font-size'].match(/^(\d+(?:\.\d+)?)px$/i);
      if (m) rootFontPx = parseFloat(m[1]);
    }
  }

  const halfPxHits = [];
  const microFails = [];
  const bodyFloorHits = [];

  const bodySelectorRe = /(?:^|[\s,>+~])(?:p|li|body|\.slide-body|\.body|\.content|\.text)(?:$|[\s,:>+~])|^--(?:slide-)?fs-body$/i;
  const metaSelectorRe = /(?:footer|source|page-num|meta|caption|footnote|badge|tag|small|sub-label)/i;

  for (const b of blocks) {
    for (const [prop, rawVal] of Object.entries(b.decls)) {
      const isFsProp = prop.toLowerCase() === 'font-size';
      const isFsVar = /^--(?:slide-)?(?:fs|font-size)-[\w-]+$/i.test(prop);
      if (!isFsProp && !isFsVar) continue;

      const resolved = resolveCssLengthPx(rawVal, vars, rootFontPx, stageH);
      if (!resolved) continue;

      if (resolved.isHalfPx) {
        halfPxHits.push(`${b.selector} { ${prop}: ${resolved.raw} }`);
      }

      const equivPt = (resolved.px / stageH) * REF_HEIGHT_PT;
      const isRootRemBase = isFsProp && (b.selector === ':root' || b.selector === 'html');
      if (!isRootRemBase && equivPt < 10 - 0.01) {
        microFails.push(`${b.selector} { ${prop}: ${rawVal} (${resolved.px.toFixed(1)}px / 折合 ${equivPt.toFixed(1)}pt < 10pt) }`);
      }

      const targetName = isFsVar ? prop : b.selector;
      if (bodySelectorRe.test(targetName) && !metaSelectorRe.test(targetName)) {
        if (equivPt < options.minBodyPt - 0.01) {
          bodyFloorHits.push(
            `${targetName} = ${resolved.px.toFixed(1)}px（基于 ${stageH}px 舞台高折合 ${equivPt.toFixed(1)}pt < 正文底线 ${options.minBodyPt}pt）`,
          );
        }
      }
    }
  }

  // 检查内联 style="...font-size:..."
  const inlineHits = [];
  for (const m of (htmlForInline || '').matchAll(/style\s*=\s*["']([^"']*font-size\s*:\s*([^;"']+)[^"']*)["']/gi)) {
    const val = m[2].trim();
    const resolved = resolveCssLengthPx(val, vars, rootFontPx, stageH);
    inlineHits.push(`style="font-size: ${val}"`);
    if (resolved?.isHalfPx) halfPxHits.push(`内联 style font-size: ${val}`);
    if (resolved) {
      const equivPt = (resolved.px / stageH) * REF_HEIGHT_PT;
      if (equivPt < 10 - 0.01) {
        microFails.push(`内联 style font-size: ${val} (折合 ${equivPt.toFixed(1)}pt < 10pt)`);
      }
    }
  }

  const uniqueHalfPx = [...new Set(halfPxHits)];
  const uniqueMicro = [...new Set(microFails)];
  const uniqueBody = [...new Set(bodyFloorHits)];

  if (uniqueHalfPx.length > 0 || uniqueMicro.length > 0) {
    return makeCheck(
      'font-size-floor',
      '3. %H 归一化字号底线',
      'fail',
      `发现折合 < 10pt 微缩字 ${uniqueMicro.length} 处、半像素字号 ${uniqueHalfPx.length} 处`,
      [...uniqueMicro.slice(0, 5), ...uniqueHalfPx.slice(0, 5), ...uniqueBody.slice(0, 3)],
    );
  }
  if (uniqueBody.length > 0) {
    const status = options.mode === 'projection' ? 'fail' : 'warn';
    return makeCheck(
      'font-size-floor',
      '3. %H 归一化字号底线',
      status,
      `正文折合字号低于 ${options.mode} 模式底线 ${options.minBodyPt}pt（共 ${uniqueBody.length} 处）`,
      [...uniqueBody.slice(0, 6), ...inlineHits.slice(0, 2)],
    );
  }
  if (inlineHits.length > 0) {
    return makeCheck(
      'font-size-floor',
      '3. %H 归一化字号底线',
      'warn',
      `字号尺寸均达标（折合 >= 10pt 且无半像素），但发现 ${inlineHits.length} 处内联 style="font-size:..." 建议收进 Token`,
      inlineHits.slice(0, 4),
    );
  }
  return makeCheck(
    'font-size-floor',
    '3. %H 归一化字号底线',
    'pass',
    `无折合 < 10pt 微缩字、无半像素字面量，且符合 ${stageH}px 舞台 %H 归一化底线`,
  );
}

function mergeSlideContrastPairs(autoPairs, explicitPairs, contrastOnly) {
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

function runCssContrastCheck(css, options) {
  const textMin = options.mode === 'projection' ? 5.5 : 4.5;
  const advisoryTarget = options.mode === 'projection' ? 7.0 : null;
  const nonTextMin = 3.0;

  const { light, dark } = themeVars(css);
  const annotations = parseAnnotations(css);
  const contrastOnly = hasContrastOnly(css);
  const modes = [{ name: '浅色', vars: light, fallbackBg: { r: 255, g: 255, b: 255, a: 1 } }];
  if (dark) modes.push({ name: '暗色', vars: dark, fallbackBg: { r: 18, g: 17, b: 15, a: 1 } });

  const fails = [];
  const warns = [];
  let tested = 0;

  for (const m of modes) {
    const explicitPairs = annotations.map((a) => ({
      label: a.label,
      fgRef: a.fgRef,
      bgRef: a.bgRef,
      min: a.min ?? textMin,
      nonText: a.min !== null && a.min <= nonTextMin,
    }));
    const autoPairs = contrastOnly ? [] : autoDiscoverPairs(m.vars, textMin, nonTextMin);
    const pairs = mergeSlideContrastPairs(autoPairs, explicitPairs, contrastOnly);

    for (const p of pairs) {
      const res = evaluatePair(p.label, p.fgRef, p.bgRef, p.min, m.vars, m.fallbackBg, Boolean(p.nonText));
      tested += 1;
      if (res.missing) {
        fails.push(`[${m.name}] ${res.label} 颜色变量缺失（${res.fgRef} / ${res.bgRef}）`);
      } else if (!res.ok) {
        fails.push(`[${m.name}] ${res.label} = ${res.ratio.toFixed(2)}:1（要求 >= ${res.min.toFixed(1)}:1，${res.fgDisplay} on ${res.bgDisplay}）`);
      } else if (!res.nonText && advisoryTarget && Number(res.ratio.toFixed(2)) < advisoryTarget) {
        warns.push(`[${m.name}] ${res.label} = ${res.ratio.toFixed(2)}:1（处于亮室投影边缘区，建议 >= 7.0:1）`);
      }
    }
  }

  // 若无语义 CSS 变量，回退检查 body / .slide / section 直接声明的 background 与 color
  if (tested === 0) {
    const blocks = readBlocks(css);
    let directBg = null;
    let directFg = null;
    for (const b of blocks) {
      if (!/(?:^|[\s,])(?:body|\.slide|section|\.deck)(?:$|[\s,:])/i.test(b.selector)) continue;
      const bgVal = b.decls['background-color'] || b.decls.background;
      const fgVal = b.decls.color;
      if (bgVal) {
        const c = resolveColor(bgVal.split(/\s+/)[0], light);
        if (c) directBg = { c, raw: bgVal.split(/\s+/)[0] };
      }
      if (fgVal) {
        const c = resolveColor(fgVal, light);
        if (c) directFg = { c, raw: fgVal };
      }
    }
    if (directBg && directFg) {
      const bgRgb = directBg.c.a < 1 ? composite(directBg.c, { r: 255, g: 255, b: 255, a: 1 }) : directBg.c;
      const fgRgb = directFg.c.a < 1 ? composite(directFg.c, bgRgb) : directFg.c;
      const ratio = contrastRatio(fgRgb, bgRgb);
      tested += 1;
      if (ratio < textMin) {
        fails.push(`直接样式 ${directFg.raw} on ${directBg.raw} = ${ratio.toFixed(2)}:1（要求 >= ${textMin.toFixed(1)}:1）`);
      } else if (advisoryTarget && Number(ratio.toFixed(2)) < advisoryTarget) {
        warns.push(`直接样式 ${directFg.raw} on ${directBg.raw} = ${ratio.toFixed(2)}:1（亮室投影建议 >= 7.0:1）`);
      }
    }
  }

  if (tested === 0) {
    return makeCheck(
      'contrast-projection',
      '4. 投影/屏显对比度',
      'warn',
      '未在样式中检测到可解析的语义色变量或直接背景/前景色对，请用 /* @contrast --fg / --bg */ 或主题变量声明后复测',
    );
  }
  if (fails.length > 0) {
    return makeCheck(
      'contrast-projection',
      '4. 投影/屏显对比度',
      'fail',
      `共测 ${tested} 组色彩对，${fails.length} 组未达 ${options.mode} 模式底线（文字 >= ${textMin}:1，非文字 >= ${nonTextMin}:1）`,
      [...fails.slice(0, 6), ...warns.slice(0, 4)],
    );
  }
  if (warns.length > 0) {
    return makeCheck(
      'contrast-projection',
      '4. 投影/屏显对比度',
      'warn',
      `共测 ${tested} 组均达硬底线 >= ${textMin}:1，但 ${warns.length} 组处于亮室投影 5.5–7.0:1 边缘区`,
      warns.slice(0, 6),
    );
  }
  return makeCheck(
    'contrast-projection',
    '4. 投影/屏显对比度',
    'pass',
    `共测 ${tested} 组色彩对全部达标（${options.mode} 模式${advisoryTarget ? '，均 >= 7.0:1 亮室安全余量' : ` >= ${textMin}:1`}）`,
  );
}

function scanProjectorHostileCss(css, htmlRaw) {
  const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const warns = [];

  const backdropMatches = cleanCss.match(/(?:-webkit-)?backdrop-filter\s*:[^;{}]+/gi) || [];
  if (backdropMatches.length > 0) {
    warns.push(`检测到 ${backdropMatches.length} 处 backdrop-filter（投影仪/PDF 导出易失效且拉低对比度，建议改用渐变暗幕遮罩）`);
  }

  const transAll = cleanCss.match(/transition(?:-property)?\s*:[^;{}]*\ball\b/gi) || [];
  if (transAll.length > 0) {
    warns.push(`检测到 ${transAll.length} 处 transition: all（应显式声明具体过渡属性）`);
  }

  const hairline = cleanCss.match(/border(?:-(?:top|right|bottom|left|width))?\s*:[^;{}]*\b0?\.\d+px\b/gi) || [];
  if (hairline.length > 0) {
    warns.push(`检测到 ${hairline.length} 处亚像素极细边框（< 1px 在投影仪上极易完全消失）`);
  }

  // 检测 <svg> 内嵌 <text>
  const svgBlocks = (htmlRaw || '').match(/<svg\b[\s\S]*?<\/svg>/gi) || [];
  const svgWithText = svgBlocks.filter((s) => /<text\b/i.test(s));
  if (svgWithText.length > 0) {
    warns.push(`检测到 ${svgWithText.length} 处 <svg> 内嵌 <text>（易发生跨端字体/折行错位，建议改为 HTML 叠层标注）`);
  }

  // 检测标题装饰性强调下划线
  const headingSelRe = /(?:^|[\s,>+~])(?:h[1-3]|\.slide-title|\.title|\.heading)(?:$|[\s,:>+~]|::after|::before)/i;
  const underlineHits = [];
  for (const b of readBlocks(css)) {
    if (!headingSelRe.test(b.selector)) continue;
    const isPseudo = /::(?:after|before)/i.test(b.selector);
    if (b.decls['border-bottom'] && !/^(?:none|0)\b/i.test(b.decls['border-bottom'])) {
      underlineHits.push(`${b.selector} { border-bottom: ${b.decls['border-bottom']} }`);
    } else if (b.decls['text-decoration'] && /underline/i.test(b.decls['text-decoration'])) {
      underlineHits.push(`${b.selector} { text-decoration: ${b.decls['text-decoration']} }`);
    } else if (isPseudo && b.decls.height && /^(?:[2-8])px$/i.test(b.decls.height.trim()) && (b.decls.background || b.decls['background-color'])) {
      underlineHits.push(`${b.selector} 伪元素装饰强调条`);
    }
  }
  if (underlineHits.length > 0) {
    warns.push(`检测到 ${underlineHits.length} 处标题装饰强调下划线（易显廉价 AI 模板感）：${underlineHits.slice(0, 3).join('；')}`);
  }

  return warns;
}

function countNonThemeCssColors(css, lightVars, darkVars) {
  const themeColors = new Set();
  for (const v of [...Object.values(lightVars || {}), ...Object.values(darkVars || {})]) {
    const c = parseColor(v);
    if (c) themeColors.add(normalizeRgbHex(c));
  }

  const extra = new Set();
  for (const b of readBlocks(css)) {
    const isThemeDef =
      b.selector === ':root' ||
      b.selector === 'html' ||
      /\[data-theme=|\[content=|\.dark\b/i.test(b.selector);
    if (isThemeDef) continue;
    for (const [prop, val] of Object.entries(b.decls)) {
      if (prop.startsWith('--')) continue;
      for (const m of val.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/g)) {
        const c = parseColor(m[0]);
        if (!c) continue;
        const hex = normalizeRgbHex(c);
        if (!themeColors.has(hex)) extra.add(hex);
      }
    }
  }
  return [...extra];
}

// ---------- HTML 幻灯片分割与分析器 ----------

function extractBalancedHtmlBlocks(html, tagName, classPattern = null) {
  const tokenRe = new RegExp(`<(\\/?)${tagName}(?=[\\s/>])([^>]*)>`, 'gi');
  const out = [];
  let depth = 0;
  let active = null;

  for (const m of html.matchAll(tokenRe)) {
    const isClose = m[1] === '/';
    const rest = m[2] || '';
    const isSelfClose = !isClose && /\/\s*$/.test(rest);
    if (!isClose && isSelfClose) continue;

    if (!isClose) {
      if (depth === 0) {
        const attrs = parseAttrs(rest);
        const matchClass = !classPattern || classPattern.test(attrs.class || '');
        if (matchClass) {
          active = { start: m.index, innerStart: m.index + m[0].length, attrs };
          depth = 1;
        }
      } else {
        depth += 1;
      }
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && active) {
        out.push({
          attrs: active.attrs,
          raw: html.slice(active.start, m.index + m[0].length),
          inner: html.slice(active.innerStart, m.index),
        });
        active = null;
      }
    }
  }
  return out;
}

function splitHtmlSlides(htmlBody) {
  // 1) 优先匹配显式 class 包含 slide 的 section/div/article
  const slideClassRe = /(?:^|\s)(?:slide|marp-slide|deck-slide)(?:\s|$)/i;
  let blocks = [
    ...extractBalancedHtmlBlocks(htmlBody, 'section', slideClassRe),
    ...extractBalancedHtmlBlocks(htmlBody, 'div', slideClassRe),
    ...extractBalancedHtmlBlocks(htmlBody, 'article', slideClassRe),
  ];

  // 2) 其次匹配 <section>（兼容 Reveal.js：展开包含子 <section> 的纵向组）
  if (blocks.length === 0) {
    const sections = extractBalancedHtmlBlocks(htmlBody, 'section');
    for (const sec of sections) {
      const nested = extractBalancedHtmlBlocks(sec.inner, 'section');
      if (nested.length > 0) blocks.push(...nested);
      else blocks.push(sec);
    }
  }

  // 3) 兜底：整页 <body> 作为 1 页
  if (blocks.length === 0) {
    const bodyMatch = htmlBody.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    blocks = [{ attrs: {}, raw: htmlBody, inner: bodyMatch ? bodyMatch[1] : htmlBody }];
  }

  return blocks.map((b, idx) => {
    const isAppendix = /<!--\s*@slide-appendix\s*-->/i.test(b.raw) || /appendix/i.test(b.attrs.class || '');
    // 剥离演讲备注 <aside class="notes"> 与 HTML 注释
    const withoutNotes = b.inner
      .replace(/<aside\b[^>]*class=["'][^"']*notes[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    const withoutCode = withoutNotes.replace(/<(?:pre|code)\b[^>]*>[\s\S]*?<\/(?:pre|code)>/gi, ' ');
    const visibleText = decodeXmlEntities(withoutNotes.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const proseText = decodeXmlEntities(withoutCode.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const hasVisual = /<(?:img|svg|canvas|video|table|figure)\b/i.test(withoutNotes);
    const bulletCount = (withoutNotes.match(/<li\b/gi) || []).length;

    const headingAndBulletSnippets = [
      ...withoutNotes.matchAll(/<(?:h[1-4]|li|th|dt|button)\b[^>]*>([\s\S]*?)<\/(?:h[1-4]|li|th|dt|button)>/gi),
      ...withoutNotes.matchAll(/<(?:div|span|p)\b[^>]*class=["'][^"']*(?:title|heading|bullet|kicker|eyebrow)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|span|p)>/gi),
    ]
      .map((m) => decodeXmlEntities(m[1].replace(/<[^>]+>/g, ' ')).trim())
      .filter(Boolean);

    return {
      slideNum: idx + 1,
      raw: b.raw,
      inner: withoutNotes,
      isAppendix,
      visibleText,
      proseText,
      hasVisual,
      bulletCount,
      headingAndBulletSnippets,
    };
  });
}

function analyzeHtml(src, filePath, options) {
  const css = extractCss(src, filePath);
  const js = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const htmlOnly = src
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  const { light, dark } = themeVars(css);
  const allVars = { ...light, ...(dark || {}) };
  const slides = splitHtmlSlides(htmlOnly);
  const stageH = detectHtmlStageHeight(css, js);
  const fullVisibleText = slides.map((s) => s.visibleText).join('\n');
  const checks = [];

  // Check 1: aspect-ratio
  {
    const combined = `${css}\n${js}`;
    const has16x9 =
      /aspect-ratio\s*:\s*16\s*\/\s*9/i.test(combined) ||
      (/(?:1920px|1920\b)/.test(combined) && /(?:1080px|1080\b)/.test(combined)) ||
      (/(?:1280px|1280\b)/.test(combined) && /(?:720px|720\b)/.test(combined)) ||
      (/(?:960px|960\b)/.test(combined) && /(?:540px|540\b)/.test(combined)) ||
      (/338\.67mm/i.test(combined) && /190\.5mm/i.test(combined)) ||
      (/13\.333in/i.test(combined) && /7\.5in/i.test(combined)) ||
      /56\.25vw/i.test(combined);
    const has4x3 =
      /aspect-ratio\s*:\s*4\s*\/\s*3/i.test(combined) ||
      (/1024px/.test(combined) && /768px/.test(combined)) ||
      (/800px/.test(combined) && /600px/.test(combined));
    const hasOverflowHidden = /overflow(?:-[xy])?\s*:\s*hidden/i.test(css);

    if (has4x3 && !has16x9) {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          options.allow43 ? 'pass' : 'fail',
          options.allow43 ? 'HTML 4:3 画布（已启用 --allow-4-3 豁免）' : '检测到 4:3 画布，规范要求锁定 16:9 宽屏（如确需 4:3 请传入 --allow-4-3）',
        ),
      );
    } else if (has16x9 && hasOverflowHidden) {
      checks.push(
        makeCheck('aspect-ratio', '1. 画布比例', 'pass', `HTML 已锁定 16:9 画布（舞台基准高 ${stageH}px）并配置 overflow: hidden`),
      );
    } else if (has16x9) {
      checks.push(
        makeCheck('aspect-ratio', '1. 画布比例', 'warn', `HTML 已锁定 16:9 画布（基准高 ${stageH}px），但缺少 overflow: hidden 防溢出声明`),
      );
    } else {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          'fail',
          '未检测到 16:9 固定舞台或 aspect-ratio: 16/9 锁定（建议固定 1920×1080 / 1280×720 + overflow: hidden）',
        ),
      );
    }
  }

  // Check 2: cjk-font-safety
  const fontInfo = extractCssFontFamilies(css, allVars);
  {
    if (fontInfo.simsunHits.length > 0) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'fail',
          `CSS 字体栈包含 SimSun/宋体（共 ${fontInfo.simsunHits.length} 处），Windows 加粗将退化为假粗体`,
          fontInfo.simsunHits.slice(0, 6),
        ),
      );
    } else if (fontInfo.zhongsongWarns.length > 0 || fontInfo.macWithoutFallback.length > 0) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'warn',
          `存在跨端 CJK 字体隐患（未兜底华文中宋 ${fontInfo.zhongsongWarns.length} 处，无回退 macOS 字体 ${fontInfo.macWithoutFallback.length} 处）`,
          [...fontInfo.zhongsongWarns.slice(0, 3), ...fontInfo.macWithoutFallback.slice(0, 3)],
        ),
      );
    } else if (hasCjkText(fullVisibleText) && fontInfo.declarations.length > 0 && !fontInfo.declarations.some((d) => isCrossPlatformCjkFont(d.val) || MACOS_ONLY_CJK_FONTS.some((m) => d.val.toLowerCase().includes(m)))) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'warn',
          '文稿含中文内容但 CSS 字体栈未显式指定中文无衬线字体（建议加入 "Noto Sans SC", "Microsoft YaHei"）',
        ),
      );
    } else {
      checks.push(makeCheck('cjk-font-safety', '2. CJK 字体安全', 'pass', '无 SimSun/华文中宋假粗体，跨端 CJK 字体栈配置安全'));
    }
  }

  // Check 3: font-size-floor
  checks.push(runCssFontSizeCheck(css, htmlOnly, allVars, stageH, options));

  // Check 4: contrast-projection
  checks.push(runCssContrastCheck(css, options));

  // Check 5: safe-zone-margin (HTML 静态检查)
  {
    const slideBlocks = readBlocks(css).filter((b) => /(?:^|[\s,])(?:\.slide|section|\.stage)(?:$|[\s,:])/i.test(b.selector));
    const zeroPadding = slideBlocks.some((b) => b.decls.padding && /^0(?:px|rem|em|%)?$/i.test(b.decls.padding.trim()));
    if (zeroPadding && !slideBlocks.some((b) => b.decls.padding && !/^0(?:px|rem|em|%)?$/i.test(b.decls.padding.trim()))) {
      checks.push(
        makeCheck(
          'safe-zone-margin',
          '5. 安全区与画布溢出',
          'warn',
          '检测到幻灯片容器 padding: 0，请确认内层内容已留足外缘 >= 4% 与底部 10% 投屏安全区',
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'safe-zone-margin',
          '5. 安全区与画布溢出',
          'pass',
          '静态样式未破坏幻灯片内边距（实际 DOM 越界与底部安全带须结合门禁 B 渲染截图复核）',
        ),
      );
    }
  }

  // Check 6: text-overlap-heuristic (HTML 静态提示)
  checks.push(
    makeCheck(
      'text-overlap-heuristic',
      '6. 文本框重叠检测',
      'pass',
      'HTML 静态扫描不计算浏览器排版几何，请在门禁 B 固定 16:9 渲染后全分辨率逐页复核零重叠',
    ),
  );

  // Check 7: slide-density
  {
    const failWords = Math.round(options.maxWords * 1.5);
    const densityFails = [];
    const densityWarns = [];
    let skippedAppendix = 0;

    for (const sl of slides) {
      if (sl.isAppendix) {
        skippedAppendix += 1;
        continue;
      }
      const counts = countWordsAndCjk(sl.visibleText);
      if (counts.total > failWords) {
        densityFails.push(`第 ${sl.slideNum} 页文字过多：${counts.total} 词/字（中 ${counts.cjk} + 英数 ${counts.latin}，> ${failWords}）`);
      } else if (counts.total > options.maxWords) {
        densityWarns.push(`第 ${sl.slideNum} 页信息偏密：${counts.total} 词/字（建议 <= ${options.maxWords}）`);
      }
      if (sl.bulletCount > 5) {
        densityWarns.push(`第 ${sl.slideNum} 页列表项过多：${sl.bulletCount} 条（建议 <= 5 条）`);
      }
    }

    if (densityFails.length > 0) {
      checks.push(
        makeCheck('slide-density', '7. 单页信息密度', 'fail', `${densityFails.length} 页字数严重超载（> ${failWords}）`, [...densityFails, ...densityWarns].slice(0, 8)),
      );
    } else if (densityWarns.length > 0) {
      checks.push(
        makeCheck('slide-density', '7. 单页信息密度', 'warn', `${densityWarns.length} 处单页字数或列表项偏密`, densityWarns.slice(0, 8)),
      );
    } else {
      checks.push(
        makeCheck(
          'slide-density',
          '7. 单页信息密度',
          'pass',
          `共检 ${slides.length - skippedAppendix} 页主内容${skippedAppendix ? `（豁免 ${skippedAppendix} 页附录）` : ''}，单页字数与要点数均在预算内`,
        ),
      );
    }
  }

  // Check 8: anti-slop-and-projector
  {
    const emojiHits = [];
    for (const sl of slides) {
      for (const txt of sl.headingAndBulletSnippets) {
        const emojis = extractEmojis(txt);
        if (emojis.length > 0) {
          emojiHits.push(`第 ${sl.slideNum} 页标题/要点「${snippet(txt, 16)}」含彩色 Emoji：${emojis.join(' ')}`);
        }
      }
    }
    const cssWarns = scanProjectorHostileCss(css, htmlOnly);
    if (emojiHits.length > 0) {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价与投影失效工艺',
          'fail',
          `标题/要点中检测到彩色 Emoji（${emojiHits.length} 处）${cssWarns.length ? `，另有 ${cssWarns.length} 项投影失效 CSS 告警` : ''}`,
          [...emojiHits.slice(0, 6), ...cssWarns],
        ),
      );
    } else if (cssWarns.length > 0) {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价与投影失效工艺',
          'warn',
          `无彩色 Emoji，但检测到 ${cssWarns.length} 类投影失效或 AI 模板味写法`,
          cssWarns,
        ),
      );
    } else {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价与投影失效工艺',
          'pass',
          '无标题/要点 Emoji、无 backdrop-filter / transition:all / <svg><text> 与装饰下划线',
        ),
      );
    }
  }

  // Check 9: style-sprawl
  {
    const fonts = [...fontInfo.primarySet];
    const extraColors = countNonThemeCssColors(css, light, dark);
    const sprawlWarns = [];
    if (fonts.length > 3) sprawlWarns.push(`字体家族过多（${fonts.length} 族 > 3）：${fonts.join(', ')}`);
    if (extraColors.length > 8) sprawlWarns.push(`非主题硬编码颜色过多（${extraColors.length} 种 > 8）：${extraColors.slice(0, 10).join(', ')}`);
    if (sprawlWarns.length > 0) {
      checks.push(makeCheck('style-sprawl', '9. 样式蔓延控制', 'warn', `检测到视觉系统发散（字体 ${fonts.length} 族，非主题色 ${extraColors.length} 种）`, sprawlWarns));
    } else {
      checks.push(makeCheck('style-sprawl', '9. 样式蔓延控制', 'pass', `字色收敛良好（字体 ${fonts.length} 族 <= 3，非主题色 ${extraColors.length} 种 <= 8）`));
    }
  }

  // Check 10: placeholders-and-blanks
  {
    const placeholderFails = [];
    const blankFails = [];
    const fakeStatWarns = [];
    for (const sl of slides) {
      if (!sl.visibleText && !sl.hasVisual) {
        blankFails.push(`第 ${sl.slideNum} 页为空白页（无可见文字且无图形媒体元素）`);
        continue;
      }
      const pHits = findPlaceholders(sl.proseText, 'html');
      if (pHits.length > 0) placeholderFails.push(`第 ${sl.slideNum} 页残留占位符：${pHits.join('、')}`);
      const fHits = findFakeStats(sl.proseText);
      if (fHits.length > 0) fakeStatWarns.push(`第 ${sl.slideNum} 页含疑似虚构/套话指标：${fHits.join('、')}`);
    }
    if (placeholderFails.length > 0 || blankFails.length > 0) {
      checks.push(
        makeCheck(
          'placeholders-and-blanks',
          '10. 占位符与空白页',
          'fail',
          `发现占位符残留 ${placeholderFails.length} 页、空白页 ${blankFails.length} 页`,
          [...placeholderFails, ...blankFails, ...fakeStatWarns].slice(0, 8),
        ),
      );
    } else if (fakeStatWarns.length > 0) {
      checks.push(makeCheck('placeholders-and-blanks', '10. 占位符与空白页', 'warn', `无占位符/空白页，但检测到 ${fakeStatWarns.length} 处疑似虚构指标`, fakeStatWarns));
    } else {
      checks.push(makeCheck('placeholders-and-blanks', '10. 占位符与空白页', 'pass', `共 ${slides.length} 页均无占位符残留、虚假套话与空白页`));
    }
  }

  return {
    format: 'html',
    stats: {
      slides: slides.length,
      canvas: `stageH=${stageH}px`,
      fonts: fontInfo.primarySet.size,
    },
    checks,
  };
}

// ---------- Markdown (Marp / Slidev) 分割与分析器 ----------

function parseMarkdownDeck(src) {
  let body = src.replace(/^\uFEFF/, '');
  let frontmatterText = '';
  const fm = {};

  const fmMatch = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    frontmatterText = fmMatch[1];
    body = body.slice(fmMatch[0].length);
    for (const line of frontmatterText.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$/);
      if (m) fm[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    }
  }

  // 按围栏代码块安全切分 --- 幻灯片分隔符
  const lines = body.split(/\r?\n/);
  const rawSegments = [];
  let current = [];
  let inFence = false;
  let fenceChar = '';

  for (const line of lines) {
    const fenceM = line.match(/^\s*(```+|~~~+)/);
    if (fenceM) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceM[1][0];
      } else if (fenceM[1][0] === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      current.push(line);
      continue;
    }
    if (!inFence && /^\s*---\s*$/.test(line)) {
      rawSegments.push(current.join('\n'));
      current = [];
    } else {
      current.push(line);
    }
  }
  rawSegments.push(current.join('\n'));

  // 合并 Slidev 逐页 frontmatter（两道 --- 之间纯 key: value 配置块）
  const isYamlOnlySegment = (seg) => {
    const nonEmpty = seg.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (nonEmpty.length === 0) return false;
    return nonEmpty.every((l) => /^[A-Za-z0-9_-]+\s*:/.test(l) || /^#/.test(l) && !/^#{1,6}\s/.test(l));
  };

  const slidesRaw = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (isYamlOnlySegment(seg) && i + 1 < rawSegments.length) {
      // 跳过 per-slide YAML，归属下一页
      continue;
    }
    slidesRaw.push(seg);
  }

  // 提取全部内联 <style> CSS
  const cssParts = [];
  for (const m of src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) cssParts.push(m[1]);
  const css = cssParts.join('\n');

  const slides = slidesRaw.map((raw, idx) => {
    const isAppendix = /<!--\s*@slide-appendix\s*-->/i.test(raw);
    // 剥离 <style> 与 <!-- 演讲备注 --> 注释
    const cleaned = raw
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    const withoutFences = cleaned.replace(/(?:```|~~~)[\s\S]*?(?:```|~~~)/g, '');
    const hasVisual = /!\[[^\]]*\]\([^)]+\)|<(?:img|svg|canvas|video|table)\b/i.test(cleaned);

    const headingAndBulletLines = [];
    let bulletCount = 0;
    for (const ln of withoutFences.split(/\r?\n/)) {
      const hM = ln.match(/^\s*#{1,6}\s+(.+)$/);
      if (hM) headingAndBulletLines.push(hM[1].trim());
      const bM = ln.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
      if (bM) {
        bulletCount += 1;
        headingAndBulletLines.push(bM[1].trim());
      }
    }

    const visibleText = cleaned
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[#>*_`~|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const proseText = withoutFences
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      slideNum: idx + 1,
      raw,
      cleaned,
      isAppendix,
      visibleText,
      proseText,
      hasVisual,
      bulletCount,
      headingAndBulletLines,
    };
  });

  return { fm, frontmatterText, css, slides };
}

function analyzeMarkdown(src, filePath, options) {
  const { fm, frontmatterText, css, slides } = parseMarkdownDeck(src);
  const { light, dark } = themeVars(css);
  const allVars = { ...light, ...(dark || {}) };
  const stageH = detectHtmlStageHeight(css);
  const fullVisibleText = slides.map((s) => s.visibleText).join('\n');
  const checks = [];

  // Check 1: aspect-ratio
  {
    const sizeVal = (fm.size || fm.aspectRatio || '').replace(/\s+/g, '');
    const is4x3 = /^4[:/]3$/i.test(sizeVal);
    const is16x9 = /^16[:/]9$/i.test(sizeVal) || /aspect-ratio\s*:\s*16\s*\/\s*9/i.test(css);
    if (is4x3) {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          options.allow43 ? 'pass' : 'fail',
          options.allow43 ? `Frontmatter 声明 ${sizeVal}（已启用 --allow-4-3 豁免）` : `Frontmatter 声明画布为 ${sizeVal}，规范要求 16:9（如确需 4:3 请传入 --allow-4-3）`,
        ),
      );
    } else if (is16x9) {
      checks.push(makeCheck('aspect-ratio', '1. 画布比例', 'pass', `Markdown 演示已显式声明 16:9 画布（${sizeVal || 'CSS 16/9'}）`));
    } else {
      checks.push(
        makeCheck(
          'aspect-ratio',
          '1. 画布比例',
          'warn',
          'Frontmatter 未显式声明 size: 16:9 或 aspectRatio: 16/9（建议显式锁定以防渲染器默认比例不一致）',
        ),
      );
    }
  }

  // Check 2: cjk-font-safety
  const fontInfo = extractCssFontFamilies(css, allVars);
  {
    const fmSimsun = SIMSUN_RE.test(frontmatterText);
    const fmZhongsong = ZHONGSONG_RE.test(frontmatterText) && !MULTI_WEIGHT_SERIF_RE.test(frontmatterText);
    const fmMacOnly = MACOS_ONLY_CJK_FONTS.some((f) => frontmatterText.toLowerCase().includes(f)) &&
      !CROSS_PLATFORM_CJK_FONTS.some((f) => frontmatterText.toLowerCase().includes(f));

    if (fontInfo.simsunHits.length > 0 || fmSimsun) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'fail',
          '检测到 SimSun/宋体字体声明，Windows 上无真实粗体会导致标题假粗体发虚',
          [...(fmSimsun ? ['Frontmatter fonts 含 SimSun/宋体'] : []), ...fontInfo.simsunHits.slice(0, 5)],
        ),
      );
    } else if (fontInfo.zhongsongWarns.length > 0 || fmZhongsong || fontInfo.macWithoutFallback.length > 0 || fmMacOnly) {
      checks.push(
        makeCheck(
          'cjk-font-safety',
          '2. CJK 字体安全',
          'warn',
          '检测到单字重华文中宋或无回退的 macOS 私有中文字体',
          [
            ...(fmZhongsong ? ['Frontmatter 含未兜底 STZhongsong/华文中宋'] : []),
            ...fontInfo.zhongsongWarns.slice(0, 3),
            ...(fmMacOnly ? ['Frontmatter 含 macOS 专属中文字体'] : []),
            ...fontInfo.macWithoutFallback.slice(0, 3),
          ],
        ),
      );
    } else {
      checks.push(makeCheck('cjk-font-safety', '2. CJK 字体安全', 'pass', '未发现 SimSun/华文中宋或无回退的 macOS 私有中文字体'));
    }
  }

  // Check 3: font-size-floor
  if (css.trim() || /style\s*=\s*["'][^"']*font-size/i.test(src)) {
    checks.push(runCssFontSizeCheck(css, src, allVars, stageH, options));
  } else {
    checks.push(
      makeCheck('font-size-floor', '3. %H 归一化字号底线', 'pass', 'Markdown 沿用主题默认字号（无自定义非法小字号/半像素覆盖，导出后请复核字号渲染）'),
    );
  }

  // Check 4: contrast-projection
  if (css.trim()) {
    checks.push(runCssContrastCheck(css, options));
  } else {
    checks.push(
      makeCheck('contrast-projection', '4. 投影/屏显对比度', 'warn', 'Markdown 未包含内联 <style> 主题色声明，导出 HTML/PDF 后请补跑 contrast.mjs --preset projection'),
    );
  }

  // Check 5 & 6
  checks.push(
    makeCheck('safe-zone-margin', '5. 安全区与画布溢出', 'pass', 'Markdown 源码不包含绝对坐标，请在导出 16:9 PDF/PNG 后执行门禁 B 安全区与底部遮挡带复核'),
  );
  checks.push(
    makeCheck('text-overlap-heuristic', '6. 文本框重叠检测', 'pass', 'Markdown 源码流式排版，请在导出 PDF/PNG 后全分辨率逐页复核无图文重叠'),
  );

  // Check 7: slide-density
  {
    const failWords = Math.round(options.maxWords * 1.5);
    const densityFails = [];
    const densityWarns = [];
    let skippedAppendix = 0;
    for (const sl of slides) {
      if (sl.isAppendix) {
        skippedAppendix += 1;
        continue;
      }
      const counts = countWordsAndCjk(sl.visibleText);
      if (counts.total > failWords) {
        densityFails.push(`第 ${sl.slideNum} 页文字过多：${counts.total} 词/字（中 ${counts.cjk} + 英数 ${counts.latin}，> ${failWords}）`);
      } else if (counts.total > options.maxWords) {
        densityWarns.push(`第 ${sl.slideNum} 页信息偏密：${counts.total} 词/字（建议 <= ${options.maxWords}）`);
      }
      if (sl.bulletCount > 5) {
        densityWarns.push(`第 ${sl.slideNum} 页列表项过多：${sl.bulletCount} 条（建议 <= 5 条）`);
      }
    }
    if (densityFails.length > 0) {
      checks.push(makeCheck('slide-density', '7. 单页信息密度', 'fail', `${densityFails.length} 页字数严重超载（> ${failWords}）`, [...densityFails, ...densityWarns].slice(0, 8)));
    } else if (densityWarns.length > 0) {
      checks.push(makeCheck('slide-density', '7. 单页信息密度', 'warn', `${densityWarns.length} 处单页字数或要点数偏密`, densityWarns.slice(0, 8)));
    } else {
      checks.push(
        makeCheck(
          'slide-density',
          '7. 单页信息密度',
          'pass',
          `共检 ${slides.length - skippedAppendix} 页主内容${skippedAppendix ? `（豁免 ${skippedAppendix} 页附录）` : ''}，演讲备注与附录已自动排除`,
        ),
      );
    }
  }

  // Check 8: anti-slop-and-projector
  {
    const emojiHits = [];
    for (const sl of slides) {
      for (const line of sl.headingAndBulletLines) {
        const emojis = extractEmojis(line);
        if (emojis.length > 0) {
          emojiHits.push(`第 ${sl.slideNum} 页标题/要点「${snippet(line, 16)}」含彩色 Emoji：${emojis.join(' ')}`);
        }
      }
    }
    const cssWarns = scanProjectorHostileCss(css, src);
    if (emojiHits.length > 0) {
      checks.push(
        makeCheck(
          'anti-slop-and-projector',
          '8. 反廉价与投影失效工艺',
          'fail',
          `标题/要点中检测到彩色 Emoji（${emojiHits.length} 处）${cssWarns.length ? `，另有 ${cssWarns.length} 项投影失效 CSS 告警` : ''}`,
          [...emojiHits.slice(0, 6), ...cssWarns],
        ),
      );
    } else if (cssWarns.length > 0) {
      checks.push(makeCheck('anti-slop-and-projector', '8. 反廉价与投影失效工艺', 'warn', `无彩色 Emoji，但检测到 ${cssWarns.length} 类投影失效或模板味写法`, cssWarns));
    } else {
      checks.push(makeCheck('anti-slop-and-projector', '8. 反廉价与投影失效工艺', 'pass', '无标题/要点彩色 Emoji 与投影失效样式'));
    }
  }

  // Check 9: style-sprawl
  {
    const fonts = [...fontInfo.primarySet];
    const extraColors = countNonThemeCssColors(css, light, dark);
    const sprawlWarns = [];
    if (fonts.length > 3) sprawlWarns.push(`字体家族过多（${fonts.length} 族 > 3）：${fonts.join(', ')}`);
    if (extraColors.length > 8) sprawlWarns.push(`非主题色过多（${extraColors.length} 种 > 8）：${extraColors.slice(0, 10).join(', ')}`);
    if (sprawlWarns.length > 0) {
      checks.push(makeCheck('style-sprawl', '9. 样式蔓延控制', 'warn', `检测到样式发散（字体 ${fonts.length} 族，非主题色 ${extraColors.length} 种）`, sprawlWarns));
    } else {
      checks.push(makeCheck('style-sprawl', '9. 样式蔓延控制', 'pass', `字色收敛良好（字体 ${fonts.length} 族 <= 3，非主题色 ${extraColors.length} 种 <= 8）`));
    }
  }

  // Check 10: placeholders-and-blanks
  {
    const placeholderFails = [];
    const blankFails = [];
    const fakeStatWarns = [];
    for (const sl of slides) {
      if (!sl.visibleText && !sl.hasVisual) {
        blankFails.push(`第 ${sl.slideNum} 页为空白页（分隔符 --- 之间无内容）`);
        continue;
      }
      const pHits = findPlaceholders(sl.proseText, 'markdown');
      if (pHits.length > 0) placeholderFails.push(`第 ${sl.slideNum} 页残留占位符：${pHits.join('、')}`);
      const fHits = findFakeStats(sl.proseText);
      if (fHits.length > 0) fakeStatWarns.push(`第 ${sl.slideNum} 页含疑似虚构/套话指标：${fHits.join('、')}`);
    }
    if (placeholderFails.length > 0 || blankFails.length > 0) {
      checks.push(
        makeCheck(
          'placeholders-and-blanks',
          '10. 占位符与空白页',
          'fail',
          `发现占位符残留 ${placeholderFails.length} 页、空白页 ${blankFails.length} 页`,
          [...placeholderFails, ...blankFails, ...fakeStatWarns].slice(0, 8),
        ),
      );
    } else if (fakeStatWarns.length > 0) {
      checks.push(makeCheck('placeholders-and-blanks', '10. 占位符与空白页', 'warn', `无占位符/空白页，但检测到 ${fakeStatWarns.length} 处疑似虚构指标`, fakeStatWarns));
    } else {
      checks.push(makeCheck('placeholders-and-blanks', '10. 占位符与空白页', 'pass', `共 ${slides.length} 页均无占位符残留、虚假套话与空白页`));
    }
  }

  return {
    format: 'markdown',
    stats: {
      slides: slides.length,
      canvas: fm.size || fm.aspectRatio || 'unspecified',
      fonts: fontInfo.primarySet.size,
      hasCjk: hasCjkText(fullVisibleText),
    },
    checks,
  };
}

// ---------- CLI 解析与主入口 ----------

function parseArgs(argv) {
  const out = {
    file: null,
    original: null,
    mode: 'projection',
    minBodyPt: 18,
    maxWords: 120,
    allow43: false,
    json: false,
    help: false,
  };

  const takeValue = (flag, idx) => {
    if (idx + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`);
    return argv[idx + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode') {
      out.mode = takeValue(a, i).toLowerCase();
      i += 1;
    } else if (a.startsWith('--mode=')) {
      out.mode = a.slice('--mode='.length).toLowerCase();
    } else if (a === '--min-body-pt') {
      out.minBodyPt = Number(takeValue(a, i));
      i += 1;
    } else if (a.startsWith('--min-body-pt=')) {
      out.minBodyPt = Number(a.slice('--min-body-pt='.length));
    } else if (a === '--max-words') {
      out.maxWords = Number(takeValue(a, i));
      i += 1;
    } else if (a.startsWith('--max-words=')) {
      out.maxWords = Number(a.slice('--max-words='.length));
    } else if (a === '--original') {
      out.original = takeValue(a, i);
      i += 1;
    } else if (a.startsWith('--original=')) {
      out.original = a.slice('--original='.length);
    } else if (a === '--allow-4-3') {
      out.allow43 = true;
    } else if (a === '--json') {
      out.json = true;
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else if (!a.startsWith('-')) {
      if (out.file) throw new Error(`仅支持单个输入文件，多余参数：${a}`);
      out.file = a;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }

  if (!['projection', 'screen'].includes(out.mode)) {
    throw new Error(`无效 --mode：${out.mode}（仅支持 projection 或 screen）`);
  }
  if (!Number.isFinite(out.minBodyPt) || out.minBodyPt <= 0) {
    throw new Error(`无效 --min-body-pt：${out.minBodyPt}`);
  }
  if (!Number.isFinite(out.maxWords) || out.maxWords <= 0) {
    throw new Error(`无效 --max-words：${out.maxWords}`);
  }
  if (out.original !== null && !String(out.original).trim()) {
    throw new Error('参数 --original 缺少有效模板路径');
  }

  return out;
}

function printHelp() {
  console.log(
    [
      '用法：',
      '  node scripts/lint-slides.mjs <deck.pptx|deck.html|deck.md> [--mode projection|screen] [--min-body-pt 18] [--max-words 120] [--allow-4-3] [--original template.pptx] [--json]',
      '',
      '参数说明：',
      '  --mode <projection|screen>  放映模式，默认 projection（投屏对比度 >=5.5:1、亮室建议 >=7.0:1，正文 <min-body-pt 报 FAIL；screen 模式对比度 >=4.5:1，正文 <min-body-pt 报 WARN）',
      '  --min-body-pt <数字>        基于 960×540pt 基准画布的 %H 归一化正文最小字号，默认 18',
      '  --max-words <数字>          单页建议字数上限（中文字 + 英文词），默认 120（超过 1.5 倍报 FAIL）',
      '  --allow-4-3                 允许 4:3 画布比例不报 FAIL',
      '  --original <template.pptx>  基线模板比对模式：抑制模板固有字体/schema 提示，但仍严拦结构/关系损坏与新增回归',
      '  --json                      以结构化 JSON 输出报告',
      '',
      '退出码：0 = 通过（0 FAIL），1 = 存在 FAIL，2 = 参数错误或损坏输入。',
    ].join('\n'),
  );
}

export async function lintSlideFile(filePath, options) {
  const ext = extname(filePath).toLowerCase();
  let result;
  if (ext === '.pptx') {
    const buf = await readFile(filePath);
    let baseline = null;
    if (options.original) {
      const origBuf = await readFile(options.original);
      baseline = collectPptxBaseline(origBuf);
    }
    result = analyzePptx(buf, options, baseline);
  } else if (ext === '.html' || ext === '.htm' || ext === '.css') {
    const src = await readFile(filePath, 'utf8');
    result = analyzeHtml(src, filePath, options);
  } else if (ext === '.md' || ext === '.markdown') {
    const src = await readFile(filePath, 'utf8');
    result = analyzeMarkdown(src, filePath, options);
  } else {
    throw new Error(`不支持的文件格式：${ext || '(无扩展名)'}（支持 .pptx / .html / .htm / .md）`);
  }

  const summary = {
    total: result.checks.length,
    pass: result.checks.filter((c) => c.status === 'pass').length,
    warn: result.checks.filter((c) => c.status === 'warn').length,
    fail: result.checks.filter((c) => c.status === 'fail').length,
  };

  return {
    file: filePath,
    format: result.format,
    mode: options.mode,
    options: {
      minBodyPt: options.minBodyPt,
      maxWords: options.maxWords,
      allow43: options.allow43,
      original: options.original || null,
    },
    stats: result.stats,
    summary,
    checks: result.checks,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.file) {
    printHelp();
    process.exit(args.help ? 0 : 2);
  }

  const report = await lintSlideFile(args.file, args);

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const tagMap = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
    console.log(
      `\n演示文稿工程底线体检：${report.file}\n  格式：${report.format.toUpperCase()} | 模式：${report.mode} | 正文底线：${report.options.minBodyPt}pt | 单页预算：${report.options.maxWords} 词/字 | 页数：${report.stats.slides}`,
    );
    console.log('------------------------------------------------------------');
    for (const c of report.checks) {
      console.log(`  [${tagMap[c.status]}] ${c.title} (${c.id})：${c.summary}`);
      for (const d of c.details) {
        console.log(`         - ${d}`);
      }
    }
    console.log('------------------------------------------------------------');
    console.log(
      `汇总：共 ${report.summary.total} 项检查，通过 ${report.summary.pass} 项，提醒 ${report.summary.warn} 项，失败 ${report.summary.fail} 项。`,
    );
  }

  process.exit(report.summary.fail > 0 ? 1 : 0);
}

let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}
if (isMain) {
  main().catch((err) => {
    console.error(`演示体检运行失败：${err.message}`);
    process.exit(2);
  });
}
