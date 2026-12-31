#!/usr/bin/env node
/**
 * test-linters.mjs — 团队设计体系脚本零依赖自动化回归测试套件（Node 18+）
 *
 * 覆盖：
 *   1. scripts/contrast.mjs（复合 :root、暗色后代不污染、分级边框门禁、--accent-indicator/--canvas、深色实心状态色配浅字(CSS/SVG/JS)、@contrast 合并与 @contrast-only、颜色/fallback 解析）
 *   2. scripts/lint-ui.mjs（内联 JS 语法与未声明变量、静态重复 id 与 JS 侧栏 innerHTML/cloneNode 重复 id、核心控件 <12px 过密字号、手机断点误藏纯图标 SVG、range/number 热区与 JS 动态 SVG 等效字号、高频 HTML 过渡控件 innerHTML 重建与点击手感统一、省略分号 transition:all、--fs-* 半像素、暗色穿帮、SimSun vs STZhongsong、嵌套 Emoji、* 0.01ms、P1 提醒、交互表格 table-layout:fixed、主面板禁 translateY、input 防抢输入与判空防 0、SVG 过渡节点原地更新、焦点保持、审美坏味道）
 *   3. scripts/lint-slides.mjs（P0 #1-#5、P1 解析补强、Check 11 PowerPoint 防修复校验、--original 模板基线比对、HTML/MD 兼容轨）
 *   4. scripts/install-skills.mjs（临时目录打包安装、--check 孤儿文件漂移拦截、安装自动清理孤儿）
 *
 * 所有临时夹具仅写入 os.tmpdir() 并在 finally 中彻底清理，严禁向仓库写入任何二进制文件。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONTRAST_SCRIPT = path.join(SCRIPT_DIR, 'contrast.mjs');
const LINT_UI_SCRIPT = path.join(SCRIPT_DIR, 'lint-ui.mjs');
const LINT_SLIDES_SCRIPT = path.join(SCRIPT_DIR, 'lint-slides.mjs');
const INSTALL_SCRIPT = path.join(SCRIPT_DIR, 'install-skills.mjs');

// ---------- 零依赖纯 JS ZIP 构建器（STORE method=0，用于内存合成最小合法 .pptx） ----------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [rawName, rawContent] of Object.entries(entries)) {
    const nameBuf = Buffer.from(rawName, 'utf8');
    const dataBuf = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(String(rawContent), 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const count = Object.keys(entries).length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// ---------- PPTX 夹具工厂 ----------

function defaultThemeXml({
  majorLatin = 'Inter',
  majorEa = 'Microsoft YaHei',
  minorLatin = 'Inter',
  minorEa = 'Microsoft YaHei',
  majorHans = '',
  minorHans = '',
  extraThemeXml = '',
} = {}) {
  const majHansNode = majorHans ? `<a:font script="Hans" typeface="${majorHans}"/>` : '';
  const minHansNode = minorHans ? `<a:font script="Hans" typeface="${minorHans}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Studio">
  <a:themeElements>
    <a:clrScheme name="Studio">
      <a:dk1><a:srgbClr val="141413"/></a:dk1>
      <a:lt1><a:srgbClr val="FAF9F5"/></a:lt1>
      <a:dk2><a:srgbClr val="2E3440"/></a:dk2>
      <a:lt2><a:srgbClr val="F2EFE9"/></a:lt2>
      <a:accent1><a:srgbClr val="1F5E8C"/></a:accent1>
      <a:accent2><a:srgbClr val="2E6F40"/></a:accent2>
      <a:accent3><a:srgbClr val="9A4C1E"/></a:accent3>
      <a:accent4><a:srgbClr val="5C4B8A"/></a:accent4>
      <a:accent5><a:srgbClr val="3D5A6C"/></a:accent5>
      <a:accent6><a:srgbClr val="6E5D4F"/></a:accent6>
      <a:hlink><a:srgbClr val="1F5E8C"/></a:hlink>
      <a:folHlink><a:srgbClr val="4A4A68"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Studio">
      <a:majorFont>
        <a:latin typeface="${majorLatin}"/>
        <a:ea typeface="${majorEa}"/>
        ${majHansNode}
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="${minorLatin}"/>
        <a:ea typeface="${minorEa}"/>
        ${minHansNode}
      </a:minorFont>
    </a:fontScheme>
    ${extraThemeXml}
  </a:themeElements>
</a:theme>`;
}

function makeTextSp({
  id = 2,
  name = 'TextBox',
  x = 914400,
  y = 685800,
  cx = 10000000,
  cy = 900000,
  text = '核心实验结论与数据验证',
  sz = 2400,
  color = '141413',
  fillHex = null,
  lineHex = null,
  latFont = 'Inter',
  eaFont = 'Microsoft YaHei',
  extraBodyPr = '',
  extraRPrAttrs = '',
  extraRPrInner = '',
  extraSpPr = '',
  styleXml = '',
  phType = '',
  paragraphsXml = null,
} = {}) {
  const fillXml = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : '';
  const lineXml = lineHex ? `<a:ln w="15875"><a:solidFill><a:srgbClr val="${lineHex}"/></a:solidFill></a:ln>` : '';
  const phXml = phType ? `<p:nvPr><p:ph type="${phType}"/></p:nvPr>` : '<p:nvPr/>';
  const rColorXml = color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : '';
  const fontXml = `${latFont ? `<a:latin typeface="${latFont}"/>` : ''}${eaFont ? `<a:ea typeface="${eaFont}"/>` : ''}`;
  const paras =
    paragraphsXml ||
    `<a:p><a:r><a:rPr sz="${sz}" ${extraRPrAttrs}>${rColorXml}${extraRPrInner}${fontXml}</a:rPr><a:t>${text}</a:t></a:r></a:p>`;
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/>${phXml}</p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      ${fillXml}${lineXml}${extraSpPr}
    </p:spPr>
    ${styleXml}
    <p:txBody>
      <a:bodyPr wrap="square">${extraBodyPr}</a:bodyPr>
      <a:lstStyle/>
      ${paras}
    </p:txBody>
  </p:sp>`;
}

function makeSlideXml({ shapesXml = '', bgXml = '', clrMapOvrXml = '', timingXml = '' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    ${bgXml}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      ${shapesXml}
    </p:spTree>
  </p:cSld>
  ${clrMapOvrXml}
  ${timingXml}
</p:sld>`;
}

function buildMinimalPptx({
  slides = [makeSlideXml({ shapesXml: makeTextSp() })],
  themeOpts = {},
  layoutXml = null,
  slideRelsOverrides = {},
  extraEntries = {},
  widthEmu = 12192000,
  heightEmu = 6858000,
} = {}) {
  const sldIds = slides.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`).join('');
  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    ...slides.map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
    ),
  ].join('');

  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIds}</p:sldIdLst>
  <p:sldSz cx="${widthEmu}" cy="${heightEmu}"/>
</p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
    'ppt/theme/theme1.xml': defaultThemeXml(themeOpts),
    'ppt/slideMasters/slideMaster1.xml': `<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
</p:sldMaster>`,
    'ppt/slideLayouts/slideLayout1.xml':
      layoutXml ||
      `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`,
  };

  for (let i = 0; i < slides.length; i += 1) {
    const n = i + 1;
    files[`ppt/slides/slide${n}.xml`] = slides[i];
    files[`ppt/slides/_rels/slide${n}.xml.rels`] =
      slideRelsOverrides[n] ||
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
  }

  Object.assign(files, extraEntries);
  return buildZip(files);
}

// ---------- 运行子进程辅助 ----------

function runNode(scriptPath, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: typeof err.status === 'number' ? err.status : 1,
      stdout: (err.stdout || '').toString(),
      stderr: (err.stderr || '').toString(),
    };
  }
}

function getSlideCheck(report, id) {
  const found = report.checks.find((c) => c.id === id);
  assert.ok(found, `报告缺少检查项 ${id}`);
  return found;
}

// ---------- 测试用例注册器 ----------

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

let tmpDir = '';

// ==================== 1. contrast.mjs 测试 ====================

test('contrast.mjs: 复合 :root + 暗色后代不污染 + 分级边框门禁 (--strict-borders)', async () => {
  const f = path.join(tmpDir, 'contrast-graded.css');
  await writeFile(
    f,
    `
:root, html[data-theme="light"] {
  --canvas: #FAF9F5;
  --surface: #FFFFFF;
  --ink: #1F2328;
  --ink-2: #524B42;
  --border-control: #D0CAC0;
  --border-strong: #6B6358;
  --accent-indicator: #1F5E8C;
}
html[data-theme="dark"] {
  --canvas: #141413;
  --surface: #1C1C1A;
  --ink: #ECEAE4;
  --ink-2: #B8B2A6;
  --border-control: #3E3C37;
  --border-strong: #8F897D;
  --accent-indicator: #7AB8F5;
}
html[data-theme="dark"] .special-pill {
  --ink: #000000;
}
`,
    'utf8',
  );
  const resDefault = runNode(CONTRAST_SCRIPT, [f]);
  assert.equal(resDefault.status, 0, `默认分级门禁应 Exit 0:\n${resDefault.stdout}\n${resDefault.stderr}`);
  assert.match(resDefault.stdout, /\[建议\].*--border-control/, '应输出 --border-control 建议项');
  assert.match(resDefault.stdout, /--accent-indicator \/ --canvas/, '应自动检测 --accent-indicator / --canvas');

  const resStrict = runNode(CONTRAST_SCRIPT, [f, '--strict-borders']);
  assert.equal(resStrict.status, 1, `--strict-borders 下低对比 --border-control 应 Exit 1:\n${resStrict.stdout}`);
});

test('contrast.mjs: --accent-indicator 与 --canvas 低对比失败', async () => {
  const f = path.join(tmpDir, 'contrast-indicator-fail.css');
  await writeFile(
    f,
    `:root { --canvas: #141413; --ink: #ECEAE4; --accent-indicator: #252522; }`,
    'utf8',
  );
  const res = runNode(CONTRAST_SCRIPT, [f]);
  assert.equal(res.status, 1, '低对比 --accent-indicator / --canvas 应 Exit 1');
  assert.match(res.stdout, /\[失败\].*--accent-indicator \/ --canvas/);
});

test('contrast.mjs: @contrast 默认合并去重 vs @contrast-only 仅测显式清单', async () => {
  const fMerge = path.join(tmpDir, 'contrast-merge.css');
  await writeFile(
    fMerge,
    `
/* @contrast --custom / --surface 4.5 自定义高亮 */
:root {
  --surface: #FFFFFF;
  --ink: #CCCCCC;
  --custom: #111111;
}
`,
    'utf8',
  );
  const rMerge = runNode(CONTRAST_SCRIPT, [fMerge]);
  assert.equal(rMerge.status, 1, '默认 @contrast 必须与自动发现合并，低对比 --ink 仍须失败');

  const fOnly = path.join(tmpDir, 'contrast-only.css');
  await writeFile(
    fOnly,
    `
/* @contrast-only */
/* @contrast --custom / --surface 4.5 自定义高亮 */
:root {
  --surface: #FFFFFF;
  --ink: #CCCCCC;
  --custom: #111111;
}
`,
    'utf8',
  );
  const rOnly = runNode(CONTRAST_SCRIPT, [fOnly]);
  assert.equal(rOnly.status, 0, '@contrast-only 应仅测显式色对并 Exit 0');
});

test('contrast.mjs: white / #rgba / var(--missing, rgba(...)) 平衡括号 fallback 解析', async () => {
  const f = path.join(tmpDir, 'contrast-colors.css');
  await writeFile(
    f,
    `
:root {
  --canvas: white;
  --surface: #ffff;
  --ink: var(--unset-ink, rgba(20, 20, 20, 0.92)) !important;
  --border-strong: #000a;
}
`,
    'utf8',
  );
  const res = runNode(CONTRAST_SCRIPT, [f]);
  assert.equal(res.status, 0, `white/#rgba/平衡括号 fallback 应通过:\n${res.stdout}\n${res.stderr}`);
});

// ==================== 2. lint-ui.mjs 测试 ====================

test('lint-ui.mjs: 省略尾分号 transition 不跨规则误报，真实 transition:all 拦截', async () => {
  const baseSafe = `
:root { --fs-body: 16px; --ink: #141413; --surface: #FFFFFF; }
body { font-size: var(--fs-body); font-family: "Microsoft YaHei", sans-serif; scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) { .a { transition: opacity 0.2s } }
.all-items { color: var(--ink) }
`;
  const fOk = path.join(tmpDir, 'ui-trans-ok.css');
  await writeFile(fOk, baseSafe, 'utf8');
  const rOk = runNode(LINT_UI_SCRIPT, [fOk]);
  assert.equal(rOk.status, 0, `省略分号后的 .all-items 不得误报 transition: all:\n${rOk.stdout}`);

  const fBad = path.join(tmpDir, 'ui-trans-bad.css');
  await writeFile(fBad, `${baseSafe}\n.bad { transition: all 0.2s }`, 'utf8');
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, '真实 transition: all 应 Exit 1');
  assert.match(rBad.stdout, /transition: all/);
});

test('lint-ui.mjs: --fs-* 半像素与省分号 font-size 半像素均拦截', async () => {
  const f = path.join(tmpDir, 'ui-halfpx.css');
  await writeFile(
    f,
    `
:root { --fs-sm: 12.5px; }
body { font-size: 14.5px }
a:focus-visible { outline: 2px solid #000; }
@media (prefers-reduced-motion: no-preference) {}
`,
    'utf8',
  );
  const res = runNode(LINT_UI_SCRIPT, [f]);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /12\.5px/);
  assert.match(res.stdout, /14\.5px/);
});

test('lint-ui.mjs: 暗色防穿帮覆盖 color:#000、html .modal、CSS4 rgb() 且支持 @theme-fixed', async () => {
  const f = path.join(tmpDir, 'ui-darkleak.css');
  await writeFile(
    f,
    `
:root { --fs-body: 16px; --bg: #fff; --ink: #111; }
html[data-theme="dark"] { --bg: #111; --ink: #eee; }
.card { color: #000; }
html .modal { background: rgb(255 255 255); }
.badge { color: #fff /* @theme-fixed */; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
`,
    'utf8',
  );
  const res = runNode(LINT_UI_SCRIPT, [f]);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /\.card \{ color: #000 \}/);
  assert.match(res.stdout, /html \.modal \{ background: rgb\(255 255 255\) \}/);
  assert.doesNotMatch(res.stdout, /\.badge/);
});

test('lint-ui.mjs: SimSun FAIL vs STZhongsong 条件 WARN', async () => {
  const fSim = path.join(tmpDir, 'ui-simsun.css');
  await writeFile(
    fSim,
    `:root { --fs-body: 16px; } body { font-family: "SimSun", serif; } a:focus-visible { outline: 2px solid #000; } @media (prefers-reduced-motion: no-preference) {}`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fSim]).status, 1, 'SimSun 必须 FAIL');

  const fZsWarn = path.join(tmpDir, 'ui-zs-warn.css');
  await writeFile(
    fZsWarn,
    `:root { --fs-body: 16px; } body { font-family: "STZhongsong", serif; scrollbar-gutter: stable; overscroll-behavior: contain; } a:focus-visible { outline: 2px solid #000; } @media (prefers-reduced-motion: no-preference) {}`,
    'utf8',
  );
  const rZsWarn = runNode(LINT_UI_SCRIPT, [fZsWarn]);
  assert.equal(rZsWarn.status, 0, '未兜底 STZhongsong 应仅 WARN 不阻塞');
  assert.match(rZsWarn.stdout, /\[提醒\].*STZhongsong/);

  const fZsOk = path.join(tmpDir, 'ui-zs-ok.css');
  await writeFile(
    fZsOk,
    `:root { --fs-body: 16px; } body { font-family: "Noto Serif SC", "STZhongsong", serif; scrollbar-gutter: stable; overscroll-behavior: contain; } a:focus-visible { outline: 2px solid #000; } @media (prefers-reduced-motion: no-preference) {}`,
    'utf8',
  );
  const rZsOk = runNode(LINT_UI_SCRIPT, [fZsOk]);
  assert.equal(rZsOk.status, 0);
  assert.doesNotMatch(rZsOk.stdout, /STZhongsong/);
});

test('lint-ui.mjs: 嵌套标签 Emoji (🚀/⚠️) 与全局 * 0.01ms 重置拦截', async () => {
  const f = path.join(tmpDir, 'ui-emoji-motion.html');
  await writeFile(
    f,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: reduce) { * { transition-duration: 0.01ms !important; } }
</style></head><body>
<header><button>OK</button><span>🚀</span></header>
<h2>⚠️ 警示</h2>
</body></html>`,
    'utf8',
  );
  const res = runNode(LINT_UI_SCRIPT, [f]);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /🚀/);
  assert.match(res.stdout, /⚠️/);
  assert.match(res.stdout, /0\.01ms/);
});

test('lint-ui.mjs: P1 提醒（重复暗色块 / overflow-x:hidden+sticky / 单边粗边框+大圆角）', async () => {
  const f = path.join(tmpDir, 'ui-p1-warns.css');
  await writeFile(
    f,
    `
:root { --fs-body: 16px; --a: #111; --b: #222; --c: #333; --d: #444; --e: #555; --f: #666; }
html[data-theme="dark"] { --a: #aaa; --b: #bbb; --c: #ccc; --d: #ddd; --e: #eee; --f: #fff; }
@media (prefers-color-scheme: dark) {
  :root { --a: #aaa; --b: #bbb; --c: #ccc; --d: #ddd; --e: #eee; --f: #fff; }
}
body { overflow-x: hidden; scrollbar-gutter: stable; overscroll-behavior: contain; }
.toc { position: sticky; top: 0; }
.card-notch { border-top: 3px solid var(--a); border-radius: 12px; }
.oral-tip { border-left: 3px solid var(--a); border-radius: 0 8px 8px 0; }
a:focus-visible { outline: 2px solid var(--a); }
@media (prefers-reduced-motion: no-preference) {}
`,
    'utf8',
  );
  const res = runNode(LINT_UI_SCRIPT, [f]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /重复定义了 6 个相同 CSS 变量/);
  assert.match(res.stdout, /overflow-x: hidden 与 position: sticky/);
  assert.match(res.stdout, /card-notch \(border-top\)/);
  assert.doesNotMatch(res.stdout, /oral-tip/);
});

test('lint-ui.mjs: Token *-ink 误作背景 & 深色表面明暗倒挂（含正反用例）', async () => {
  const fBad = path.join(tmpDir, 'ui-ink-dark-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; --surface: #FFFFFF; --surface-soft: #F2F4F5; --ok-ink: #145334; --ok-bar: #1F7A4A; }
html[data-theme="dark"] { --surface: #18201E; --surface-soft: #202927; --ok-ink: #86DBA8; --ok-bar: #4AB87A; }
.action-checkbox:checked { background-color: var(--ok-ink); }
.matrix-cell { background-color: var(--surface-soft); }
.matrix-cell:hover { background-color: var(--surface); }
.mode-switch { background-color: var(--surface-soft); }
.mode-btn[aria-pressed="true"] { background-color: var(--surface); }
a:focus-visible { outline: 2px solid var(--ok-bar); }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body><div class="mode-switch"><button class="mode-btn" aria-pressed="true">A</button></div></body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1);
  assert.match(rBad.stdout, /Token 语义角色越界.*\.action-checkbox:checked/);
  assert.match(rBad.stdout, /\.matrix-cell:hover 悬停变暗/);
  assert.match(rBad.stdout, /容器 \.mode-switch\(--surface-soft\) 内激活态 \.mode-btn\[aria-pressed="true"\]\(--surface\)/);

  const fGood = path.join(tmpDir, 'ui-ink-dark-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; --well-bg: #E6E9EC; --surface: #FFFFFF; --surface-soft: #F3F5F7; --ok-bar: #1F7A4A; --ink: #111111; }
html[data-theme="dark"] { --well-bg: #121619; --surface: #1B2126; --surface-soft: #232B32; --ok-bar: #4AB87A; --ink: #E5E9EC; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.action-checkbox:checked { background-color: var(--ok-bar); }
.mode-switch { background-color: var(--well-bg); }
.mode-btn[aria-pressed="true"] { background-color: var(--surface-soft); }
.matrix-cell { background-color: var(--surface); }
.matrix-cell:hover { background-color: var(--surface-soft); }
a:focus-visible { outline: 2px solid var(--ok-bar); }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body><div class="mode-switch"><button class="mode-btn" aria-pressed="true">A</button></div></body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `合规深色凹槽分层应零失败:\n${rGood.stdout}`);
});

test('lint-ui.mjs: 行内 nowrap 与盒模型切换 / Grid 未闭合槽位 / @container 排序栏提醒', async () => {
  const fBad = path.join(tmpDir, 'ui-inline-grid-bad.css');
  await writeFile(
    fBad,
    `
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.inline-code { white-space: nowrap; }
.cloze-target.is-masked { display: inline-block; position: relative; }
.cloze-target.is-masked::after { content: "点击"; position: absolute; inset: 0; }
@media (max-width: 980px) {
  .row { grid-template-areas: "id status" "title title"; }
  .c-id { grid-area: id; }
  .c-title { grid-area: title; }
}
/* comment */ @container (max-width: 720px) {
  .tbl thead { display: none; }
}
@media (max-width: 760px) {
  .mobile-sort-bar { display: flex; }
}
a:focus-visible { outline: 2px solid #000; }
@media (prefers-reduced-motion: no-preference) {}
`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1);
  assert.match(rBad.stdout, /行内文本滥用 white-space: nowrap.*\.inline-code/);
  assert.match(rBad.stdout, /行内状态类切换盒模型或叠字/);
  assert.match(rBad.stdout, /Grid 槽位未闭合.*status/);
  assert.match(rBad.stdout, /@container \(720px\).*@media \(760px\)/);
});

test('lint-ui.mjs: 宽幅 SVG 窄屏字号、小屏热区、animation-timeline 漏判与 aria-current 同步', async () => {
  const fBad = path.join(tmpDir, 'ui-svg-enh-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; --accent: #9E331F; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.bench-svg { width: 100%; height: auto; }
.toc-link:is(:target-current, .target-current) { color: var(--accent); }
.faq-item summary::before { width: 10px; height: 10px; }
@media (max-width: 640px) {
  .mini-btn { min-height: 28px; }
}
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: scroll()) {
    .prog { animation-timeline: scroll(root block); }
  }
}
a:focus-visible { outline: 2px solid var(--accent); }
</style></head><body>
<nav><a href="#s1" class="toc-link" aria-current="true">S1</a></nav>
<svg id="chart" class="bench-svg" viewBox="0 0 640 200"><text x="10" y="20" font-size="11">P99</text></svg>
<script>const ok = CSS.supports('animation-timeline: scroll()');</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1);
  assert.match(rBad.stdout, /宽幅 SVG 窄屏字号过小.*#chart/);
  assert.match(rBad.stdout, /移动端触控热区不足 36px.*\.mini-btn/);
  assert.doesNotMatch(rBad.stdout, /\.faq-item/);
  assert.match(rBad.stdout, /animation-timeline: scroll\(\).*prefers-reduced-motion/);
  assert.match(rBad.stdout, /缺少 \[aria-current="true"\] 兜底样式.*\.toc-link/);

  const fGood = path.join(tmpDir, 'ui-svg-enh-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; --accent: #9E331F; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.bench-svg { width: 100%; min-width: 560px; height: auto; }
.toc-link:is(:target-current, .target-current), .toc-link[aria-current="true"] { color: var(--accent); }
@media (max-width: 640px) {
  .mini-btn { min-height: 44px; }
}
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: scroll()) {
    .prog { animation-timeline: scroll(root block); }
  }
}
a:focus-visible { outline: 2px solid var(--accent); }
</style></head><body>
<nav><a href="#s1" class="toc-link" aria-current="true">S1</a></nav>
<svg id="chart" class="bench-svg" viewBox="0 0 640 200"><text x="10" y="20" font-size="11">P99</text></svg>
<script>const ok = CSS.supports('animation-timeline: scroll()') && window.matchMedia('(prefers-reduced-motion: no-preference)').matches;</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `合规 SVG/进度条/aria-current 应零失败:\n${rGood.stdout}`);
});

test('lint-ui.mjs: 交互表格缺失 table-layout: fixed 拦截、带 colgroup 放行与 @table-auto 豁免', async () => {
  const fBad = path.join(tmpDir, 'ui-table-fixed-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.rules-table { width: 100%; border-collapse: collapse; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<table class="rules-table"><thead><tr><th>规则</th><th>状态</th></tr></thead><tbody id="rulesBody"></tbody></table>
<script>document.getElementById('rulesBody').innerHTML = '<tr><td>P1</td><td><span class="status-badge">运行中</span><input type="checkbox"></td></tr>';</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, 'JS 渲染含开关/徽章的交互表格缺失 table-layout: fixed 必须 FAIL');
  assert.match(rBad.stdout, /交互表格缺失 table-layout: fixed.*\.rules-table/);

  const fGood = path.join(tmpDir, 'ui-table-fixed-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.rules-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<table class="rules-table"><colgroup><col style="width:60%"><col style="width:40%"></colgroup><tbody><tr><td>P1</td><td><label><input type="checkbox"> 启用</label></td></tr></tbody></table>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `已声明 table-layout: fixed + colgroup 应通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /交互表格已声明 table-layout: fixed/);

  const fExempt = path.join(tmpDir, 'ui-table-auto-exempt.html');
  await writeFile(
    fExempt,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.rules-table { width: 100%; table-layout: auto /* @table-auto */; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<table class="rules-table"><tbody><tr><td><button type="button">编辑</button></td></tr></tbody></table>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fExempt]).status, 0, '@table-auto 注解应正确豁免');
});

test('lint-ui.mjs: 主面板切页动画滥用 translateY 拦截、纯 opacity 放行与 @reading-transition 豁免', async () => {
  const fBad = path.join(tmpDir, 'ui-panel-ty-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
@media (prefers-reduced-motion: no-preference) {
  .view-panel.panel-enter { animation: panelIn 160ms ease-out both; }
  @keyframes panelIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
}
a:focus-visible { outline: 2px solid #1F5E8C; }
</style></head><body>
<div role="tablist"><button role="tab" aria-selected="true">规则</button></div>
<section role="tabpanel" class="view-panel"></section>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') {} });</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, '主面板切页动画使用 translateY 必须 FAIL');
  assert.match(rBad.stdout, /主面板切页动画滥用 translateY 位移.*panelIn/);

  const fGood = path.join(tmpDir, 'ui-panel-opacity-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
@media (prefers-reduced-motion: no-preference) {
  .view-panel.panel-enter { animation: panelFade 140ms ease-out both; }
  @keyframes panelFade { from { opacity: 0; } to { opacity: 1; } }
}
a:focus-visible { outline: 2px solid #1F5E8C; }
</style></head><body>
<div role="tablist"><button role="tab" aria-selected="true">规则</button></div>
<section role="tabpanel" class="view-panel"></section>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') {} });</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `纯 opacity 面板切换应 PASS:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /主面板 Tab\/视图切换无 translateY 纵向位移抖动/);

  const fReading = path.join(tmpDir, 'ui-panel-reading-exempt.html');
  await writeFile(
    fReading,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
@media (prefers-reduced-motion: no-preference) {
  .view-panel.panel-enter { animation: folioIn 180ms ease-out both /* @reading-transition */; }
  @keyframes folioIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
}
a:focus-visible { outline: 2px solid #1F5E8C; }
</style></head><body>
<section role="tabpanel" class="view-panel"></section>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fReading]).status, 0, '@reading-transition 注解应放行单篇精读纵向入场');
});

test('lint-ui.mjs: input 事件内 Math.max 覆写输入框值拦截、blur/change 校正放行与顶部 hidden 横幅提醒', async () => {
  const fBad = path.join(tmpDir, 'ui-input-clamp-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<div class="shadow-alert" hidden>前缀遮蔽警示</div>
<input id="qpsInput" type="number" value="450">
<script>
const qpsInput = document.getElementById('qpsInput');
qpsInput.addEventListener('input', (e) => {
  const v = Math.max(10, Math.min(15000, Number(e.target.value) || 10));
  e.target.value = v;
});
</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, 'input 事件内 Math.max 覆写 e.target.value 必须 FAIL');
  assert.match(rBad.stdout, /input 事件内使用 Math\.max 反向覆写当前输入框 value/);
  assert.match(rBad.stdout, /\[提醒\].*hidden 显隐切换的警示\/状态横幅/);

  const fBadReceiver = path.join(tmpDir, 'ui-input-clamp-rec.html');
  await writeFile(
    fBadReceiver,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="timeoutInput" type="number" value="3000">
<script>
const timeoutInput = document.getElementById('timeoutInput');
timeoutInput.addEventListener('input', () => {
  timeoutInput.value = Math.max(100, parseInt(timeoutInput.value, 10) || 100);
});
</script>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fBadReceiver]).status, 1, 'input 事件覆写同接收者 timeoutInput.value 必须 FAIL');

  const fBadNamed = path.join(tmpDir, 'ui-input-clamp-named.html');
  await writeFile(
    fBadNamed,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="simQps" type="number" value="320">
<script>
const simQps = document.getElementById('simQps');
function handleQps(evt) {
  const clamped = Math.max(10, Number(evt.target.value) || 10);
  evt.target.value = clamped;
}
simQps.addEventListener('input', handleQps);
</script>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fBadNamed]).status, 1, '具名函数 input 监听内 Math.max 覆写 evt.target.value 必须 FAIL');

  const fGood = path.join(tmpDir, 'ui-input-clamp-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<dialog><p class="alert-banner" hidden>校验失败</p></dialog>
<input id="qpsInput" type="number" value="450">
<input id="qpsRange" type="range" value="450">
<script>
const qpsInput = document.getElementById('qpsInput');
const qpsRange = document.getElementById('qpsRange');
qpsInput.addEventListener('input', () => {
  const raw = qpsInput.value.trim();
  if (raw === '') return;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return;
  qpsRange.value = Math.min(10000, Math.max(10, n));
});
qpsInput.addEventListener('blur', () => {
  qpsInput.value = Math.max(10, Math.min(15000, parseInt(qpsInput.value, 10) || 10));
});
qpsRange.addEventListener('input', () => {
  qpsInput.value = qpsRange.value;
});
</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `input 仅同步滑块、blur 做 Clamp 应通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /input 事件无 Math\.max 反向覆写抢输入隐患/);
  assert.doesNotMatch(rGood.stdout, /hidden 显隐切换的警示\/状态横幅/, '<dialog> 内部错误提示不得误报顶栏横幅');
});

test('lint-ui.mjs: input 事件未判空直接 Number("") / 一元 + 误触发 0 拦截、判空/range/豁免放行', async () => {
  const fBadDirect = path.join(tmpDir, 'ui-input-empty-num-bad.html');
  await writeFile(
    fBadDirect,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="rolloutNum" type="number" min="0" max="100" value="35">
<script>
const el = { rolloutNum: document.getElementById('rolloutNum') };
el.rolloutNum.addEventListener('input', function () {
  const raw = Number(el.rolloutNum.value);
  if (Number.isFinite(raw) && raw >= 0 && raw <= 100) { window.__rollout = raw; }
});
</script>
</body></html>`,
    'utf8',
  );
  const rBadDirect = runNode(LINT_UI_SCRIPT, [fBadDirect]);
  assert.equal(rBadDirect.status, 1, '未判空直接 Number(el.rolloutNum.value) 必须 FAIL');
  assert.match(rBadDirect.stdout, /input 事件未判空直接对输入框值调用 Number\(\) \/ 一元 \+/);

  const fBadUnary = path.join(tmpDir, 'ui-input-empty-unary-bad.html');
  await writeFile(
    fBadUnary,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="retries" type="number" min="0" max="5" value="2">
<script>
const retries = document.getElementById('retries');
retries.addEventListener('input', (e) => {
  const s = e.target.value.trim();
  const n = +s;
  if (n >= 0 && n <= 5) window.__retries = n;
});
</script>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fBadUnary]).status, 1, '未判空的一元 +s 必须 FAIL');

  const fGood = path.join(tmpDir, 'ui-input-empty-num-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="rolloutNum" type="number" min="0" max="100" value="35">
<input id="rolloutSlide" type="range" min="0" max="100" value="35">
<input id="prefixInput" type="text" value="/api/">
<script>
const rolloutNum = document.getElementById('rolloutNum');
const rolloutSlide = document.getElementById('rolloutSlide');
const prefixInput = document.getElementById('prefixInput');
rolloutNum.addEventListener('input', (e) => {
  if (e.target.value.trim() === '') return;
  const raw = Number(e.target.value.trim());
  if (Number.isFinite(raw) && raw >= 0 && raw <= 100) window.__rollout = raw;
});
rolloutSlide.addEventListener('input', () => {
  window.__rollout = Number(rolloutSlide.value);
});
prefixInput.addEventListener('input', () => {
  window.__path = '/' + prefixInput.value;
});
</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `已判空 / range 滑块 / 字符串拼接不应误报:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /input 事件数值解析前均已判空防误触发 0/);

  const fExempt = path.join(tmpDir, 'ui-input-empty-num-exempt.html');
  await writeFile(
    fExempt,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<input id="delay" type="number" min="0" value="5">
<script>
document.getElementById('delay').addEventListener('input', (e) => {
  /* @empty-number-ok */
  window.__delay = Number(e.target.value);
});
</script>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fExempt]).status, 0, '@empty-number-ok 应正确豁免');
});

test('lint-ui.mjs: 带 CSS transition 的 SVG 节点被 innerHTML 销毁重建拦截 & 原地更新/焦点保持校验', async () => {
  const fBadSvg = path.join(tmpDir, 'ui-svg-rebuild-bad.html');
  await writeFile(
    fBadSvg,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.ruler-pin { transition: transform 200ms ease-out; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<svg viewBox="0 0 600 120"><g id="ruler-content"></g></svg>
<ol id="list"></ol>
<script>
function svgEl(tag, attrs) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.keys(attrs).forEach((k) => n.setAttribute(k, attrs[k]));
  return n;
}
function renderRuler(x) {
  const g = document.getElementById('ruler-content');
  g.innerHTML = '';
  const pin = svgEl('g', { class: 'ruler-pin', style: 'transform: translateX(' + x + 'px)' });
  g.appendChild(pin);
}
function renderList() {
  const list = document.getElementById('list');
  list.innerHTML = '<li><label><input type="checkbox" class="switch-input"> 启用</label><button type="button" aria-pressed="true" class="toggle-chip">GET</button></li>';
}
</script>
</body></html>`,
    'utf8',
  );
  const rBadSvg = runNode(LINT_UI_SCRIPT, [fBadSvg]);
  assert.equal(rBadSvg.status, 1, '带 CSS transition 的 SVG 节点被 innerHTML = "" 全量销毁重建必须 FAIL');
  assert.match(rBadSvg.stdout, /带 CSS transition 的 SVG 指示节点被 innerHTML \/ replaceChildren 全量销毁重建.*\.ruler-pin/);
  assert.match(rBadSvg.stdout, /\[提醒\].*高频交互列表\/芯片容器.*焦点保持逻辑/);

  const fBadTplSvg = path.join(tmpDir, 'ui-svg-rebuild-tpl-bad.html');
  await writeFile(
    fBadTplSvg,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.cursor-dot { transition: transform 180ms ease-out; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<svg id="chart" viewBox="0 0 600 120"></svg>
<script>
const updateChart = (x) => {
  document.getElementById('chart').innerHTML = '<g class="cursor-dot" style="transform:translateX(' + x + 'px)"></g>';
};
</script>
</body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_UI_SCRIPT, [fBadTplSvg]).status, 1, '模板字符串覆盖注入带 transition 的 SVG 节点必须 FAIL');

  const fGood = path.join(tmpDir, 'ui-svg-inplace-focus-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 16px; }
body { scrollbar-gutter: stable; overscroll-behavior: contain; }
.ruler-pin { transition: transform 200ms ease-out; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<svg viewBox="0 0 600 120"><g id="ruler-content"><g id="pin-0" class="ruler-pin"></g></g></svg>
<ol id="list"></ol>
<script>
function updateRuler(x) {
  const pin = document.getElementById('pin-0');
  pin.style.transform = 'translateX(' + x + 'px)';
}
function renderList() {
  const activeKey = document.activeElement && document.activeElement.getAttribute('data-focus-key');
  const list = document.getElementById('list');
  list.innerHTML = '<li><label><input type="checkbox" class="switch-input" data-focus-key="sw-1"> 启用</label></li>';
  if (activeKey && !list.contains(document.activeElement)) {
    const next = list.querySelector('[data-focus-key="' + activeKey + '"]');
    if (next) next.focus();
  }
}
</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `SVG 原地更新 transform + data-focus-key 焦点恢复应通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /带 CSS transition 的 SVG 指示节点无 innerHTML 全量销毁重建隐患/);
  assert.match(rGood.stdout, /高频交互列表\/芯片容器重建已具备焦点保持机制/);
  assert.doesNotMatch(rGood.stdout, /\[提醒\].*焦点保持逻辑/);
});

test('lint-ui.mjs: 审美坏味道体检（滥用 700 字重 / 24px 点阵套壳 / 列表贴纸轰炸 / 四方框 SVG 流程图）', async () => {
  const fSmell = path.join(tmpDir, 'ui-aesthetic-smells.html');
  await writeFile(
    fSmell,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; --border: rgba(0, 0, 0, 0.08); }
body {
  font-size: var(--fs-body);
  background-image: radial-gradient(circle, rgba(0, 0, 0, 0.06) 1px, transparent 1.1px);
  background-size: 24px 24px;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
}
.t1 { font-weight: 700; }
.t2 { font-weight: 700; }
.t3 { font-weight: 700; }
.t4 { font-weight: 700; }
.t5 { font-weight: 700; }
.t6 { font-weight: 600; }
.badge { border: 1px solid var(--border); border-radius: 999px; }
.method-pill { border: 1px solid var(--border); border-radius: 4px; }
.topology-svg { width: 100%; min-width: 620px; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<svg class="topology-svg" viewBox="0 0 700 132">
  <path d="M 128 66 L 194 66"></path>
  <rect x="12" y="34" width="116" height="64" rx="8"></rect>
  <rect x="194" y="34" width="132" height="64" rx="8"></rect>
  <rect x="388" y="34" width="128" height="64" rx="8"></rect>
  <text x="20" y="50" font-size="12">A</text><text x="20" y="68" font-size="11">a</text>
  <text x="200" y="50" font-size="12">B</text><text x="200" y="68" font-size="11">b</text>
  <text x="394" y="50" font-size="12">C</text><text x="394" y="68" font-size="11">c</text>
</svg>
<ol id="list"></ol>
<script>
function renderRows(items) {
  const ul = document.getElementById('list');
  items.forEach((it) => {
    const li = document.createElement('li');
    const b1 = document.createElement('span'); b1.className = 'badge';
    const b2 = document.createElement('span'); b2.className = 'badge';
    it.methods.forEach(() => {
      const p = document.createElement('span'); p.className = 'method-pill'; li.appendChild(p);
    });
    li.appendChild(b1); li.appendChild(b2);
    ul.appendChild(li);
  });
}
</script>
</body></html>`,
    'utf8',
  );
  const rSmell = runNode(LINT_UI_SCRIPT, [fSmell]);
  assert.equal(rSmell.status, 0, `审美坏味道为轻量 [提醒]，不应导致 Exit 1:\n${rSmell.stdout}`);
  assert.match(rSmell.stdout, /\[提醒\].*过度滥用 font-weight: 700\/bold/);
  assert.match(rSmell.stdout, /\[提醒\].*重复点阵底纹背景/);
  assert.match(rSmell.stdout, /\[提醒\].*堆叠过量带边框圆角徽章\/药丸/);
  assert.match(rSmell.stdout, /\[提醒\].*简笔画方框式 SVG 流程图/);

  const fClean = path.join(tmpDir, 'ui-aesthetic-clean.html');
  await writeFile(
    fClean,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; --border: rgba(255, 255, 255, 0.08); }
body { font-size: var(--fs-body); background: #0D0E11; scrollbar-gutter: stable; overscroll-behavior: contain; }
.title { font-weight: 600; letter-spacing: -0.025em; }
.row-title { font-weight: 500; }
.tab-btn { font-weight: 500; }
.kpi-num { font-weight: 600; letter-spacing: -0.03em; }
.status-dot { width: 6px; height: 6px; border-radius: 50%; }
.ruler-svg { width: 100%; min-width: 620px; }
a:focus-visible { outline: 2px solid #7C8CE0; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<svg class="ruler-svg" viewBox="0 0 700 120">
  <line x1="120" y1="20" x2="680" y2="20"></line>
  <rect x="120" y="34" width="560" height="14" rx="4"></rect>
  <rect x="120" y="64" width="220" height="14" rx="4"></rect>
  <rect x="120" y="94" width="380" height="14" rx="4"></rect>
  <text x="10" y="45" font-size="11">flag_a</text><text x="10" y="75" font-size="11">flag_b</text>
  <text x="10" y="105" font-size="11">flag_c</text><text x="120" y="12" font-size="11">0</text>
  <text x="400" y="12" font-size="11">50</text><text x="680" y="12" font-size="11">99</text>
</svg>
<ul><li><span class="status-dot"></span><span>正常</span><code>GET /api/v1</code></li></ul>
</body></html>`,
    'utf8',
  );
  const rClean = runNode(LINT_UI_SCRIPT, [fClean]);
  assert.equal(rClean.status, 0, `Linear/Geist 纯净排版与定量 SVG 标尺应 0 失败:\n${rClean.stdout}`);
  assert.match(rClean.stdout, /字重克制良好/);
  assert.doesNotMatch(rClean.stdout, /\[提醒\]/, `干净 Linear 样板不应触发任何审美提醒:\n${rClean.stdout}`);
});

test('contrast.mjs: 深色模式下实心 --success/--warn/--danger 配白字（含 CSS 与 JS/SVG）对比度硬拦截', async () => {
  const fBad = path.join(tmpDir, 'contrast-dark-status-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root {
  --canvas: #FFFFFF; --surface: #F7F7F8; --ink: #111318; --ink-2: #525866;
  --accent: #1F5E8C; --accent-on: #FFFFFF; --success: #15803D; --warn: #B45309; --danger: #B91C1C;
}
html[data-theme="dark"] {
  --canvas: #0D0E11; --surface: #141519; --ink: #E8EBF0; --ink-2: #9AA1AE;
  --accent: #5C8CF0; --accent-on: #FFFFFF; --success: #4ADE80; --warn: #FBBF24; --danger: #F87171;
}
.status-pill { background: var(--warn); color: #fff; }
</style></head><body>
<svg id="s" viewBox="0 0 200 60"><g id="layer"></g></svg>
<script>
const layer = document.getElementById('layer');
layer.innerHTML = '<rect fill="var(--success)" width="40" height="16"/><text fill="var(--accent-on)">OK</text>';
</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(CONTRAST_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, '深色模式下亮绿/亮琥珀实心底配纯白字必须 FAIL');
  assert.match(rBad.stdout, /实心状态色配浅字.*--warn/);
  assert.match(rBad.stdout, /实心状态色配浅字\(JS\/SVG\).*--success/);

  const fGood = path.join(tmpDir, 'contrast-dark-status-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root {
  --canvas: #FFFFFF; --surface: #F7F7F8; --ink: #111318; --ink-2: #525866;
  --accent: #1F5E8C; --accent-on: #FFFFFF; --success: #15803D; --success-on: #FFFFFF;
}
html[data-theme="dark"] {
  --canvas: #0D0E11; --surface: #141519; --ink: #E8EBF0; --ink-2: #9AA1AE;
  --accent: #2563EB; --accent-on: #FFFFFF; --success: #4ADE80; --success-on: #062814;
}
.status-pill { background: var(--success); color: var(--success-on); }
</style></head><body></body></html>`,
    'utf8',
  );
  const rGood = runNode(CONTRAST_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `深色状态色使用专用高对比 --success-on 应通过:\n${rGood.stdout}`);
});

test('lint-ui.mjs: 运行期 JS 零报错底线（语法编译 + 未声明自由标识符拦截 + @globals 豁免）', async () => {
  const fUndecl = path.join(tmpDir, 'ui-js-undecl-bad.html');
  await writeFile(
    fUndecl,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body><script>
(function () {
  'use strict';
  function initNodes() {
    if (svgNodesInited) return;
    svgNodesInited = true;
  }
  initNodes();
})();
</script></body></html>`,
    'utf8',
  );
  const rUndecl = runNode(LINT_UI_SCRIPT, [fUndecl]);
  assert.equal(rUndecl.status, 1, '漏声明 svgNodesInited 必须 FAIL');
  assert.match(rUndecl.stdout, /未声明自由标识符.*svgNodesInited/);

  const fSyntax = path.join(tmpDir, 'ui-js-syntax-bad.html');
  await writeFile(
    fSyntax,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body><script>
function broken( { return 1; }
</script></body></html>`,
    'utf8',
  );
  const rSyntax = runNode(LINT_UI_SCRIPT, [fSyntax]);
  assert.equal(rSyntax.status, 1, '内联 JS 语法错误必须 FAIL');
  assert.match(rSyntax.stdout, /内联 JS 语法校验失败/);

  const fGood = path.join(tmpDir, 'ui-js-safe-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body><script>
/* @globals ExternalBridge */
(function () {
  'use strict';
  let inited = false;
  const cfg = { mode: 'strict', list: [1, 2, 3] };
  const { mode, list: [first, ...rest] } = cfg;
  const mapped = rest.map((x, idx) => \`\${mode}-\${first}-\${x + idx}\`);
  if (typeof ExternalBridge !== 'undefined') ExternalBridge.send(mapped);
  try { inited = true; } catch (err) { console.warn(err.message); }
  return inited;
})();
</script></body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `合法解构/模板/箭头函数/@globals 应通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /内联 JS 运行期安全静态校验通过/);
});

test('lint-ui.mjs: 手机断点藏图标误伤纯图标按钮拦截（.topbar-actions .icon 误伤 #themeToggle）与 :not(.btn-icon) 放行', async () => {
  const fBad = path.join(tmpDir, 'ui-mobile-icon-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
.icon-sun { display: block; }
.icon-moon { display: none; }
html[data-theme="dark"] .icon-sun { display: none; }
html[data-theme="dark"] .icon-moon { display: block; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
@media (max-width: 640px) {
  .topbar-actions .icon { display: none; }
}
</style></head><body>
<div class="topbar-actions">
  <button class="btn"><svg class="icon" viewBox="0 0 16 16"></svg>导出</button>
  <button class="btn btn-icon" id="themeToggle" aria-label="切换主题">
    <svg class="icon icon-sun" viewBox="0 0 16 16"></svg>
    <svg class="icon icon-moon" viewBox="0 0 16 16"></svg>
  </button>
</div>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, '手机断点 .topbar-actions .icon { display: none } 误伤纯图标按钮 #themeToggle 必须 FAIL');
  assert.match(rBad.stdout, /手机断点藏图标误伤纯图标按钮.*#themeToggle/);

  const fGood = path.join(tmpDir, 'ui-mobile-icon-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
.icon-sun { display: block; }
.icon-moon { display: none; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
@media (max-width: 640px) {
  .topbar-actions .btn:not(.btn-icon) .icon { display: none; }
}
</style></head><body>
<div class="topbar-actions">
  <button class="btn"><svg class="icon" viewBox="0 0 16 16"></svg>导出</button>
  <button class="btn btn-icon" id="themeToggle" aria-label="切换主题">
    <svg class="icon icon-sun" viewBox="0 0 16 16"></svg>
  </button>
</div>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `:not(.btn-icon) 精确保护纯图标按钮应通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /手机断点未误伤纯图标按钮内部 <svg>/);
});

test('lint-ui.mjs: 核心控件 <12px 过密字号、range/number 触控热区、JS 动态子容器 SVG 等效字号与高频过渡控件 innerHTML 重建提醒', async () => {
  const fBad = path.join(tmpDir, 'ui-density-touch-svg-bad.html');
  await writeFile(
    fBad,
    `<!doctype html><html><head><style>
:root { --fs-xs: 11px; --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
.btn { font-size: var(--fs-xs); transition: background-color 140ms ease; cursor: pointer; }
.control { font-size: var(--fs-xs); }
.search-input { font-size: var(--fs-xs); }
.code-cell { font-size: var(--fs-xs); }
.switch-input { transition: background-color 160ms ease; cursor: pointer; }
.seg-btn { cursor: pointer; }
.mode-btn { cursor: pointer; }
.topo-svg { width: 100%; min-width: 480px; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
@media (max-width: 640px) {
  .search-input { min-height: 44px; }
}
</style></head><body>
<input type="range" id="simErrRange" min="0" max="20" value="1">
<input type="number" class="control" id="qpsNum" value="100">
<svg id="topoSvg" class="topo-svg" viewBox="0 0 680 320"><g id="nodesLayer"></g></svg>
<div id="rail"></div>
<script>
const rail = document.getElementById('rail');
const nodesLayer = document.getElementById('nodesLayer');
function renderRail() {
  rail.innerHTML = '<label><input type="checkbox" class="switch-input" data-focus-key="k1">启用</label>';
}
function renderNodes() {
  nodesLayer.innerHTML = '<text x="20" y="20" font-size="10">S1</text>';
}
renderRail();
renderNodes();
</script>
</body></html>`,
    'utf8',
  );
  const rBad = runNode(LINT_UI_SCRIPT, [fBad]);
  assert.equal(rBad.status, 1, '<12px 核心控件大面积使用与宽 SVG 真实渲染等效字号不足必须 FAIL');
  assert.match(rBad.stdout, /核心正文\/按钮\/输入框\/代码区大面积使用 < 12px 过密字号/);
  assert.match(rBad.stdout, /宽幅 SVG 窄屏字号过小.*#topoSvg/);
  assert.match(rBad.stdout, /\[提醒\].*input\[type="range"\].*触控热区/);
  assert.match(rBad.stdout, /\[提醒\].*input\[type="number"\].*触控热区/);
  assert.match(rBad.stdout, /\[提醒\].*高频状态控件带 CSS transition.*renderRail\(\) 重建 \.switch-input/);
  assert.match(rBad.stdout, /\[提醒\].*全站可点击控件过渡手感不统一/);

  const fGood = path.join(tmpDir, 'ui-density-touch-svg-good.html');
  await writeFile(
    fGood,
    `<!doctype html><html><head><style>
:root { --fs-xs: 11px; --fs-sm: 12px; --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
.kicker { font-size: var(--fs-xs); }
.btn { font-size: var(--fs-sm); transition: background-color 140ms ease; cursor: pointer; }
.control { font-size: var(--fs-sm); }
.search-input { font-size: var(--fs-sm); }
.seg-btn { cursor: pointer; transition: color 140ms ease; }
.mode-btn { cursor: pointer; transition: color 140ms ease; }
.topo-svg { width: 100%; min-width: 600px; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
@media (max-width: 640px) {
  input[type="range"], input[type="number"] { min-height: 44px; }
}
</style></head><body>
<input type="range" id="simErrRange" min="0" max="20" value="1">
<input type="number" class="control" id="qpsNum" value="100">
<svg id="topoSvg" class="topo-svg" viewBox="0 0 680 320"><g id="nodesLayer"></g></svg>
<script>
const nodesLayer = document.getElementById('nodesLayer');
function renderNodes() {
  nodesLayer.innerHTML = '<text x="20" y="20" font-size="12">S1</text>';
}
renderNodes();
</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fGood]);
  assert.equal(rGood.status, 0, `合规字号/热区/SVG 等效字号/统一过渡应全部通过:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /正文与核心交互控件无 < 12px 过密字号/);
  assert.match(rGood.stdout, /宽幅 SVG 窄屏等效字号可读/);
  assert.doesNotMatch(rGood.stdout, /\[提醒\].*触控热区/);
  assert.doesNotMatch(rGood.stdout, /\[提醒\].*过渡手感不统一/);
});

test('lint-ui.mjs: 静态 HTML 重复 id 与 JS 侧栏 innerHTML/cloneNode 克隆重复 id 拦截（含剥离 [id] 放行）', async () => {
  const fStaticBad = path.join(tmpDir, 'ui-dup-id-static-bad.html');
  await writeFile(
    fStaticBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<button id="exportBtn" data-id="exportBtn">导出</button>
<button id="exportBtn">再导出</button>
</body></html>`,
    'utf8',
  );
  const rStaticBad = runNode(LINT_UI_SCRIPT, [fStaticBad]);
  assert.equal(rStaticBad.status, 1, '静态 HTML 重复 id 必须 FAIL');
  assert.match(rStaticBad.stdout, /静态 HTML 存在重复 id.*#exportBtn \(×2\)/);

  const fCloneBad = path.join(tmpDir, 'ui-dup-id-clone-bad.html');
  await writeFile(
    fCloneBad,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<aside><div id="sidebarScroll"><button id="sidebarNewBtn">新建</button></div></aside>
<div id="mobileDrawer"></div>
<script>
const mobileDrawer = document.getElementById('mobileDrawer');
function openMobileNav() {
  mobileDrawer.innerHTML = document.getElementById('sidebarScroll').innerHTML;
}
openMobileNav();
</script>
</body></html>`,
    'utf8',
  );
  const rCloneBad = runNode(LINT_UI_SCRIPT, [fCloneBad]);
  assert.equal(rCloneBad.status, 1, 'JS innerHTML 直接复制含 id 桌面侧栏必须 FAIL');
  assert.match(rCloneBad.stdout, /JS 克隆含 id 容器将产生运行期重复 id.*#sidebarScroll.*#sidebarNewBtn/);

  const fCloneNodeGood = path.join(tmpDir, 'ui-dup-id-clone-good.html');
  await writeFile(
    fCloneNodeGood,
    `<!doctype html><html><head><style>
:root { --fs-body: 14px; }
body { font-size: var(--fs-body); scrollbar-gutter: stable; overscroll-behavior: contain; }
a:focus-visible { outline: 2px solid #1F5E8C; }
@media (prefers-reduced-motion: no-preference) {}
</style></head><body>
<aside><div id="sidebarScroll"><button id="sidebarNewBtn" data-action="new">新建</button></div></aside>
<div id="mobileDrawer"></div>
<script>
const sidebarScroll = document.getElementById('sidebarScroll');
const mobileDrawer = document.getElementById('mobileDrawer');
function openMobileNav() {
  const clone = sidebarScroll.cloneNode(true);
  clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  mobileDrawer.replaceChildren(clone);
}
openMobileNav();
</script>
</body></html>`,
    'utf8',
  );
  const rGood = runNode(LINT_UI_SCRIPT, [fCloneNodeGood]);
  assert.equal(rGood.status, 0, `剥离后代 [id] 后克隆应放行:\n${rGood.stdout}`);
  assert.match(rGood.stdout, /DOM id 唯一性校验通过/);
});

// ==================== 3. lint-slides.mjs 测试 ====================

test('lint-slides.mjs: 干净原生 16:9 PPTX 全 11 项检查 PASS', async () => {
  const f = path.join(tmpDir, 'slide-clean.pptx');
  await writeFile(f, buildMinimalPptx());
  const res = runNode(LINT_SLIDES_SCRIPT, [f, '--json']);
  assert.equal(res.status, 0, `干净 PPTX 应 Exit 0:\n${res.stdout}\n${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.summary.total, 11);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.warn, 0, `预期 0 WARN，实际:\n${JSON.stringify(report.checks.filter((c) => c.status !== 'pass'), null, 2)}`);
});

test('lint-slides.mjs P0 #1: <a:tcPr> 边框灰与 <a:rPr> 描边色不被误当底色/字色', async () => {
  const tblXml = `<p:graphicFrame>
    <p:nvGraphicFramePr><p:cNvPr id="5" name="Tbl1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="914400" y="1800000"/><a:ext cx="10000000" cy="2400000"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl>
        <a:tblPr/>
        <a:tblGrid><a:gridCol w="5000000"/><a:gridCol w="5000000"/></a:tblGrid>
        <a:tr h="600000">
          <a:tc>
            <a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600"><a:ln><a:solidFill><a:srgbClr val="FAF9F5"/></a:solidFill></a:ln><a:solidFill><a:srgbClr val="141413"/></a:solidFill><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>指标</a:t></a:r></a:p></a:txBody>
            <a:tcPr><a:lnB w="12700"><a:solidFill><a:srgbClr val="222222"/></a:solidFill></a:lnB></a:tcPr>
          </a:tc>
          <a:tc>
            <a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="141413"/></a:solidFill><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>数值</a:t></a:r></a:p></a:txBody>
            <a:tcPr><a:lnB w="12700"><a:solidFill><a:srgbClr val="222222"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:tcPr>
          </a:tc>
        </a:tr>
      </a:tbl>
    </a:graphicData></a:graphic>
  </p:graphicFrame>`;
  const f = path.join(tmpDir, 'slide-p0-1.pptx');
  await writeFile(f, buildMinimalPptx({ slides: [makeSlideXml({ shapesXml: tblXml })] }));
  const res = runNode(LINT_SLIDES_SCRIPT, [f, '--json']);
  assert.equal(res.status, 0, `直系 solidFill 应正确跳过 lnB/ln:\n${res.stdout}`);
  assert.equal(getSlideCheck(JSON.parse(res.stdout), 'contrast-projection').status, 'pass');
});

test('lint-slides.mjs P0 #2: <p:graphicFrame> <p:xfrm> 画布越界硬拦截', async () => {
  const oobTbl = `<p:graphicFrame>
    <p:nvGraphicFramePr><p:cNvPr id="5" name="OobTbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="9000000" y="1800000"/><a:ext cx="5000000" cy="1800000"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="5000000"/></a:tblGrid>
        <a:tr h="600000"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="141413"/></a:solidFill></a:rPr><a:t>越界表</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>
      </a:tbl>
    </a:graphicData></a:graphic>
  </p:graphicFrame>`;
  const f = path.join(tmpDir, 'slide-p0-2.pptx');
  await writeFile(f, buildMinimalPptx({ slides: [makeSlideXml({ shapesXml: oobTbl })] }));
  const res = runNode(LINT_SLIDES_SCRIPT, [f, '--json']);
  assert.equal(res.status, 1);
  assert.equal(getSlideCheck(JSON.parse(res.stdout), 'safe-zone-margin').status, 'fail');
});

test('lint-slides.mjs P0 #3: 中文 来源：/注：/© 长页脚不误报字号 FAIL 或安全区 WARN', async () => {
  const shapesXml = [
    makeTextSp({ id: 2, y: 685800, text: '主结论标题页', sz: 2800 }),
    makeTextSp({
      id: 3,
      x: 600000,
      y: 6200000,
      cx: 10000000,
      cy: 350000,
      sz: 1200,
      text: '来源：2026Q1 实测数据台账与全量压测记录（样本量 N=128，经双盲复核无缺失）',
    }),
    makeTextSp({
      id: 4,
      x: 600000,
      y: 6450000,
      cx: 5000000,
      cy: 250000,
      sz: 1100,
      text: '注：所有应力单位均为兆帕并已按标准工况折算',
    }),
    makeTextSp({
      id: 5,
      x: 7000000,
      y: 6450000,
      cx: 4000000,
      cy: 250000,
      sz: 1100,
      text: '© 2026 Studio Engineering Research Group All Rights Reserved',
    }),
  ].join('');
  const f = path.join(tmpDir, 'slide-p0-3.pptx');
  await writeFile(f, buildMinimalPptx({ slides: [makeSlideXml({ shapesXml })] }));
  const res = runNode(LINT_SLIDES_SCRIPT, [f, '--json']);
  assert.equal(res.status, 0, `中文页脚应豁免:\n${res.stdout}`);
  const report = JSON.parse(res.stdout);
  assert.equal(getSlideCheck(report, 'font-size-floor').status, 'pass');
  assert.equal(getSlideCheck(report, 'safe-zone-margin').status, 'pass');
});

test('lint-slides.mjs P0 #4: z-order 底层深色矩形 + fillRef + gradFill/pic 转 WARN + 叠层卡片墙与爆框', async () => {
  // 4a) 白字透明文本框叠深色矩形 & fillRef 深色矩形 -> Check 4 PASS
  const darkRect = `<p:sp>
    <p:nvSpPr><p:cNvPr id="2" name="DarkBanner"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="914400" y="900000"/><a:ext cx="10000000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="141413"/></a:solidFill></p:spPr>
  </p:sp>`;
  const whiteOverlay = makeTextSp({
    id: 3,
    x: 1100000,
    y: 1050000,
    cx: 9000000,
    cy: 900000,
    sz: 2400,
    color: 'FFFFFF',
    text: '深色底框上的白色标题',
  });
  const fillRefRect = `<p:sp>
    <p:nvSpPr><p:cNvPr id="4" name="StyleBanner"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="914400" y="2600000"/><a:ext cx="10000000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    <p:style><a:fillRef idx="1"><a:schemeClr val="dk1"/></a:fillRef></p:style>
  </p:sp>`;
  const whiteOverlay2 = makeTextSp({
    id: 5,
    x: 1100000,
    y: 2750000,
    cx: 9000000,
    cy: 900000,
    sz: 2200,
    color: 'FFFFFF',
    text: '通过 fillRef 承托的白字',
  });
  const fBanner = path.join(tmpDir, 'slide-p0-4a.pptx');
  await writeFile(fBanner, buildMinimalPptx({ slides: [makeSlideXml({ shapesXml: darkRect + whiteOverlay + fillRefRect + whiteOverlay2 })] }));
  const rBanner = runNode(LINT_SLIDES_SCRIPT, [fBanner, '--json']);
  assert.equal(rBanner.status, 0, `叠层白字 on 深色矩形应 PASS:\n${rBanner.stdout}`);
  assert.equal(getSlideCheck(JSON.parse(rBanner.stdout), 'contrast-projection').status, 'pass');

  // 4b) gradFill 背景上的白字应标 WARN（而非 1.00:1 假 FAIL）
  const gradBg = `<p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="141413"/></a:gs><a:gs pos="100000"><a:srgbClr val="1F5E8C"/></a:gs></a:gsLst></a:gradFill></p:bgPr></p:bg>`;
  const fGrad = path.join(tmpDir, 'slide-p0-4b.pptx');
  await writeFile(
    fGrad,
    buildMinimalPptx({
      slides: [makeSlideXml({ bgXml: gradBg, shapesXml: makeTextSp({ color: 'FFFFFF', text: '渐变底图上的白字' }) })],
    }),
  );
  const rGrad = runNode(LINT_SLIDES_SCRIPT, [fGrad, '--json']);
  assert.equal(rGrad.status, 0, `gradFill 背景文字不得误判 1.00:1 FAIL:\n${rGrad.stdout}`);
  assert.equal(getSlideCheck(JSON.parse(rGrad.stdout), 'contrast-projection').status, 'warn');

  // 4c) 无文本填充矩形 + 透明文本框组卡：6 页正文全卡片墙 -> Check 8 触发卡片墙 WARN；且叠层爆框升格 FAIL
  const makeLayeredCardSlide = () => {
    const pieces = [makeTextSp({ id: 2, x: 914400, y: 500000, cx: 10000000, cy: 700000, sz: 2600, text: '方案对比页' })];
    for (let k = 0; k < 3; k += 1) {
      const bx = 914400 + k * 3400000;
      pieces.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${10 + k * 2}" name="Card${k}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${bx}" y="1500000"/><a:ext cx="3100000" cy="3600000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F2EFE9"/></a:solidFill></p:spPr></p:sp>`,
      );
      pieces.push(
        makeTextSp({
          id: 11 + k * 2,
          x: bx + 150000,
          y: 1700000,
          cx: 2800000,
          cy: 1200000,
          sz: 1800,
          text: `模块 ${k + 1} 简述`,
        }),
      );
    }
    return makeSlideXml({ shapesXml: pieces.join('') });
  };
  const fCards = path.join(tmpDir, 'slide-p0-4c.pptx');
  await writeFile(
    fCards,
    buildMinimalPptx({
      slides: [
        makeSlideXml({ shapesXml: makeTextSp({ text: '封面页标题' }) }),
        makeLayeredCardSlide(),
        makeLayeredCardSlide(),
        makeLayeredCardSlide(),
        makeLayeredCardSlide(),
        makeLayeredCardSlide(),
      ],
    }),
  );
  const rCards = runNode(LINT_SLIDES_SCRIPT, [fCards, '--json']);
  const c8 = getSlideCheck(JSON.parse(rCards.stdout), 'anti-slop-and-projector');
  assert.equal(c8.status, 'warn');
  assert.match(c8.details.join('\n'), /卡片墙占比偏高/, '应识破无文本底框+透明文本框组成的卡片墙');
  assert.match(c8.details.join('\n'), /超大空心卡片/, '应识破叠层超大空心卡片');

  // 4d) 透明文本框在底层定高卡片内严重垂直爆框 -> Check 6 FAIL
  const smallCard = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="TightCard"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="1500000"/><a:ext cx="2600000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F2EFE9"/></a:solidFill></p:spPr></p:sp>`;
  const overflowTxt = makeTextSp({
    id: 3,
    x: 960000,
    y: 1540000,
    cx: 2500000,
    cy: 640000,
    sz: 2000,
    text: '这是一段极长的说明文本用于验证透明文本框在底层定高卡片容器中严重垂直溢出时被准确升级为爆框失败拦截',
  });
  const fOv = path.join(tmpDir, 'slide-p0-4d.pptx');
  await writeFile(fOv, buildMinimalPptx({ slides: [makeSlideXml({ shapesXml: smallCard + overflowTxt })] }));
  const rOv = runNode(LINT_SLIDES_SCRIPT, [fOv, '--json']);
  assert.equal(rOv.status, 1);
  assert.equal(getSlideCheck(JSON.parse(rOv.stdout), 'text-overlap-heuristic').status, 'fail');
});

test('lint-slides.mjs P0 #5: theme Hans 宋体 FAIL、华文中宋 WARN、cxnSp 框线对比度、pic 投影与统一表格阈值', async () => {
  // 5a) theme script="Hans" typeface="宋体" -> Check 2 FAIL
  const fHans = path.join(tmpDir, 'slide-p0-5a.pptx');
  await writeFile(
    fHans,
    buildMinimalPptx({ themeOpts: { majorEa: '', minorEa: '', majorHans: '宋体', minorHans: '宋体' } }),
  );
  const rHans = runNode(LINT_SLIDES_SCRIPT, [fHans, '--json']);
  assert.equal(rHans.status, 1);
  assert.equal(getSlideCheck(JSON.parse(rHans.stdout), 'cjk-font-safety').status, 'fail');

  // 5b) theme STZhongsong -> Check 2 WARN + cxnSp low-contrast FAIL + pic outerShdw WARN + 5x5 table projection WARN
  const cxnXml = `<p:cxnSp>
    <p:nvCxnSpPr><p:cNvPr id="6" name="Line1"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
    <p:spPr><a:xfrm><a:off x="914400" y="2000000"/><a:ext cx="6000000" cy="0"/></a:xfrm><a:ln w="19050"><a:solidFill><a:srgbClr val="E5E5E5"/></a:solidFill></a:ln></p:spPr>
  </p:cxnSp>`;
  const picXml = `<p:pic>
    <p:nvPicPr><p:cNvPr id="7" name="Pic1"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:spPr><a:xfrm><a:off x="914400" y="2400000"/><a:ext cx="2000000" cy="1500000"/></a:xfrm><a:effectLst><a:outerShdw blurRad="50800"/></a:effectLst></p:spPr>
  </p:pic>`;
  const makeTable = (rows, cols) => {
    const grid = Array.from({ length: cols }, () => `<a:gridCol w="${Math.floor(8000000 / cols)}"/>`).join('');
    const trs = Array.from({ length: rows }, (_, r) => {
      const tcs = Array.from(
        { length: cols },
        (_, c) =>
          `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="141413"/></a:solidFill></a:rPr><a:t>R${r}C${c}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`,
      ).join('');
      return `<a:tr h="400000">${tcs}</a:tr>`;
    }).join('');
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Tbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="3200000" y="2400000"/><a:ext cx="8000000" cy="2400000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  };
  const fCombo = path.join(tmpDir, 'slide-p0-5b.pptx');
  await writeFile(
    fCombo,
    buildMinimalPptx({
      themeOpts: { majorEa: 'STZhongsong', minorEa: 'Microsoft YaHei' },
      slides: [makeSlideXml({ shapesXml: makeTextSp() + cxnXml + picXml + makeTable(5, 5) })],
    }),
  );
  const rCombo = runNode(LINT_SLIDES_SCRIPT, [fCombo, '--json']);
  assert.equal(rCombo.status, 1);
  const rep = JSON.parse(rCombo.stdout);
  assert.equal(getSlideCheck(rep, 'cjk-font-safety').status, 'warn');
  assert.equal(getSlideCheck(rep, 'contrast-projection').status, 'fail');
  assert.match(getSlideCheck(rep, 'contrast-projection').details.join('\n'), /连接线/);
  assert.equal(getSlideCheck(rep, 'anti-slop-and-projector').status, 'warn');
  assert.match(getSlideCheck(rep, 'anti-slop-and-projector').details.join('\n'), /图片\/截图框投影/);
  assert.equal(getSlideCheck(rep, 'slide-density').status, 'warn');
});

test('lint-slides.mjs P1: normAutofit fontScale、clrMapOvr 暗页、raw-math/fig_01_、纯矢量页、安全区 4.5% 与要点 >5', async () => {
  // P1a) normAutofit fontScale="50000" 把 18pt 压成 9pt -> Check 3 FAIL
  const fScale = path.join(tmpDir, 'slide-p1-scale.pptx');
  await writeFile(
    fScale,
    buildMinimalPptx({
      slides: [makeSlideXml({ shapesXml: makeTextSp({ sz: 1800, extraBodyPr: '<a:normAutofit fontScale="50000"/>' }) })],
    }),
  );
  const rScale = runNode(LINT_SLIDES_SCRIPT, [fScale, '--json']);
  assert.equal(rScale.status, 1);
  assert.equal(getSlideCheck(JSON.parse(rScale.stdout), 'font-size-floor').status, 'fail');
  assert.match(getSlideCheck(JSON.parse(rScale.stdout), 'font-size-floor').details[0], /50%=9\.0pt/);

  // P1b) clrMapOvr 暗页覆写 + 等宽代码框跳过 M_max/__foo__ + 纯矢量图示页不判空白
  const clrOvr = `<p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:clrMapOvr>`;
  const darkSlide = makeSlideXml({
    clrMapOvrXml: clrOvr,
    shapesXml:
      makeTextSp({ id: 2, y: 685800, color: null, text: '暗页继承主题浅字' }) +
      makeTextSp({
        id: 3,
        y: 2200000,
        color: null,
        latFont: 'Consolas',
        eaFont: 'Microsoft YaHei',
        text: 'const M_max = __val__ + F_max + V_ref; // ___',
      }),
  });
  const vectorOnlySlide = makeSlideXml({
    shapesXml: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="NodeA"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="2000000" y="2000000"/><a:ext cx="2000000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1F5E8C"/></a:solidFill></p:spPr></p:sp>`,
  });
  const fP1b = path.join(tmpDir, 'slide-p1-b.pptx');
  await writeFile(fP1b, buildMinimalPptx({ slides: [darkSlide, vectorOnlySlide] }));
  const rP1b = runNode(LINT_SLIDES_SCRIPT, [fP1b, '--json']);
  assert.equal(rP1b.status, 0, `clrMapOvr 暗页 + 代码框 + 纯矢量页应通过:\n${rP1b.stdout}`);
  const repB = JSON.parse(rP1b.stdout);
  assert.equal(getSlideCheck(repB, 'contrast-projection').status, 'pass');
  assert.equal(getSlideCheck(repB, 'anti-slop-and-projector').status, 'pass');
  assert.equal(getSlideCheck(repB, 'placeholders-and-blanks').status, 'pass');

  // P1c) 非等宽正文含 fig_01_ 与 M_max/V_ref、x=4.1% 侵入 4.5% 安全区、6 条项目符号 -> 均触发 WARN
  const sixBullets = Array.from(
    { length: 6 },
    (_, i) => `<a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="141413"/></a:solidFill><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>要点 ${i + 1}</a:t></a:r></a:p>`,
  ).join('');
  const fP1c = path.join(tmpDir, 'slide-p1-c.pptx');
  await writeFile(
    fP1c,
    buildMinimalPptx({
      slides: [
        makeSlideXml({
          shapesXml:
            makeTextSp({ id: 2, x: 500000, y: 685800, text: 'fig_01_架构图中 M_max 与 V_ref 校验' }) +
            makeTextSp({ id: 3, x: 914400, y: 1800000, cy: 3600000, paragraphsXml: sixBullets }),
        }),
      ],
    }),
  );
  const rP1c = runNode(LINT_SLIDES_SCRIPT, [fP1c, '--json']);
  const repC = JSON.parse(rP1c.stdout);
  assert.equal(getSlideCheck(repC, 'safe-zone-margin').status, 'warn');
  assert.equal(getSlideCheck(repC, 'slide-density').status, 'warn');
  assert.equal(getSlideCheck(repC, 'anti-slop-and-projector').status, 'warn');
  assert.match(getSlideCheck(repC, 'anti-slop-and-projector').details.join('\n'), /M_max/);
  assert.match(getSlideCheck(repC, 'anti-slop-and-projector').details.join('\n'), /fig_01_/);
});

test('lint-slides.mjs Check 11: 图表静默损坏 traps（stacked outEnd / 断轴 / 组合双轴<2 / crossesAt / 重复 order）', async () => {
  const badChartXml = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:plotArea>
    <c:barChart>
      <c:barDir val="col"/><c:grouping val="stacked"/>
      <c:ser><c:idx val="0"/><c:order val="0"/></c:ser>
      <c:ser><c:idx val="1"/><c:order val="0"/></c:ser>
      <c:dLbls><c:dLblPos val="outEnd"/></c:dLbls>
      <c:axId val="100"/><c:axId val="999"/>
    </c:barChart>
    <c:lineChart>
      <c:ser><c:idx val="2"/><c:order val="2"/></c:ser>
      <c:axId val="100"/>
    </c:lineChart>
    <c:catAx><c:axId val="100"/><c:crossesAt val="autoZero"/></c:catAx>
  </c:plotArea></c:chart>
</c:chartSpace>`;

  const fChart = path.join(tmpDir, 'slide-check11-chart.pptx');
  await writeFile(
    fChart,
    buildMinimalPptx({
      extraEntries: { 'ppt/charts/chart1.xml': badChartXml },
    }),
  );

  const res = runNode(LINT_SLIDES_SCRIPT, [fChart, '--json']);
  assert.equal(res.status, 1);
  const c11 = getSlideCheck(JSON.parse(res.stdout), 'ooxml-repair-safety');
  assert.equal(c11.status, 'fail');
  const fullMsg = `${c11.summary}\n${c11.details.join('\n')}`;
  assert.match(fullMsg, /outEnd/);
  assert.match(fullMsg, /crossesAt/);
  assert.match(fullMsg, /order/);
  assert.match(fullMsg, /axId val="999"/);
  assert.match(fullMsg, /有效坐标轴/);
});

test('lint-slides.mjs Check 11: DrawingML 损坏 traps（srgbClr / prstDash / NaN / 重复 tableStyleId / 空 txBody 与 nvGrpSpPr）', async () => {
  const badSlide = makeSlideXml({
    shapesXml:
      makeTextSp({
        id: 2,
        text: '非法颜色与虚线测试',
        extraSpPr: '<a:ln><a:solidFill><a:srgbClr val="bg2"/></a:solidFill><a:prstDash val="solid,dash"/></a:ln>',
      }) +
      `<p:sp><p:nvSpPr><p:cNvPr id="3" name="NanBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="NaN" y="1000000"/><a:ext cx="1000000" cy="500000"/></a:xfrm></p:spPr><p:txBody/></p:sp>` +
      `<p:grpSp><p:nvGrpSpPr/><p:grpSpPr/></p:grpSp>` +
      `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="DupTblStyle"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="3000000"/><a:ext cx="4000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr><a:tableStyleId>{A}</a:tableStyleId><a:tableStyleId>{B}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="4000000"/></a:tblGrid><a:tr h="500000"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="141413"/></a:solidFill></a:rPr><a:t>A</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
  });

  const fBad = path.join(tmpDir, 'slide-check11-dml.pptx');
  await writeFile(fBad, buildMinimalPptx({ slides: [badSlide] }));

  const res = runNode(LINT_SLIDES_SCRIPT, [fBad, '--json']);
  assert.equal(res.status, 1);
  const c11 = getSlideCheck(JSON.parse(res.stdout), 'ooxml-repair-safety');
  assert.equal(c11.status, 'fail');
  const fullMsg = `${c11.summary}\n${c11.details.join('\n')}`;
  assert.match(fullMsg, /srgbClr/);
  assert.match(fullMsg, /prstDash/);
  assert.match(fullMsg, /NaN/);
  assert.match(fullMsg, /tableStyleId/);
  assert.match(fullMsg, /txBody/);
  assert.match(fullMsg, /nvGrpSpPr/);
});

test('lint-slides.mjs Check 11: 单独校验孤立 timing、重复 layout rel、共享 notesSlide、ZIP 目录与 CJK 字距', async () => {
  const fRel = path.join(tmpDir, 'slide-check11-rels.pptx');
  await writeFile(
    fRel,
    buildMinimalPptx({
      slides: [
        makeSlideXml({
          shapesXml: makeTextSp({ id: 2, text: '中文宽字距测试', extraRPrAttrs: 'spc="200"' }),
          timingXml: `<p:timing><p:bldLst><p:bldP spid="777" grpId="0"/></p:bldLst></p:timing>`,
        }),
        makeSlideXml({ shapesXml: makeTextSp({ id: 2, text: '共享备注页二' }) }),
      ],
      slideRelsOverrides: {
        1: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
          <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
        </Relationships>`,
        2: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
        </Relationships>`,
      },
      extraEntries: { 'ppt/slides/': '' },
    }),
  );
  const res = runNode(LINT_SLIDES_SCRIPT, [fRel, '--json']);
  assert.equal(res.status, 1);
  const c11 = getSlideCheck(JSON.parse(res.stdout), 'ooxml-repair-safety');
  const joined = c11.details.join('\n');
  assert.match(joined, /spid="777"/);
  assert.match(joined, /重复 slideLayout 关系/);
  assert.match(joined, /共享同一备注部件/);
  assert.match(joined, /冗余目录项/);
  assert.match(joined, /中文字符间距过宽/);
});

test('lint-slides.mjs --original: 抑制模板固有字体/目录/layout 提示，但严拦结构损坏与新增回归', async () => {
  const quirkyLayout = `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="9" name="Deco"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:ln><a:solidFill><a:srgbClr val="bg2"/></a:solidFill></a:ln></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`;
  const fOrig = path.join(tmpDir, 'template-orig.pptx');
  await writeFile(
    fOrig,
    buildMinimalPptx({
      themeOpts: { majorEa: 'STZhongsong', minorEa: 'Microsoft YaHei' },
      layoutXml: quirkyLayout,
      extraEntries: { 'ppt/slides/': '' },
    }),
  );

  // 未引入新缺陷的衍生稿 -> --original 下全部抑制通过 (0 FAIL, 0 WARN)
  const fCleanDerived = path.join(tmpDir, 'derived-clean.pptx');
  await writeFile(
    fCleanDerived,
    buildMinimalPptx({
      themeOpts: { majorEa: 'STZhongsong', minorEa: 'Microsoft YaHei' },
      layoutXml: quirkyLayout,
      extraEntries: { 'ppt/slides/': '' },
      slides: [makeSlideXml({ shapesXml: makeTextSp({ text: '基于企业模板正常编辑的新页面' }) })],
    }),
  );
  const rDerived = runNode(LINT_SLIDES_SCRIPT, [fCleanDerived, '--original', fOrig, '--json']);
  assert.equal(rDerived.status, 0, `--original 应抑制模板固有提示:\n${rDerived.stdout}`);
  const repDerived = JSON.parse(rDerived.stdout);
  assert.ok(repDerived.stats.suppressedFromOriginal >= 3, '应至少抑制 3 项模板固有问题');
  assert.equal(getSlideCheck(repDerived, 'cjk-font-safety').status, 'pass');
  assert.equal(getSlideCheck(repDerived, 'ooxml-repair-safety').status, 'pass');

  // 引入孤立 timing spid 的衍生稿 -> --original 仍必须硬拦截 Exit 1
  const fBrokenDerived = path.join(tmpDir, 'derived-broken.pptx');
  await writeFile(
    fBrokenDerived,
    buildMinimalPptx({
      themeOpts: { majorEa: 'STZhongsong', minorEa: 'Microsoft YaHei' },
      layoutXml: quirkyLayout,
      extraEntries: { 'ppt/slides/': '' },
      slides: [
        makeSlideXml({
          shapesXml: makeTextSp({ text: '删除了动画目标但未清 timing' }),
          timingXml: `<p:timing><p:bldLst><p:bldP spid="404" grpId="0"/></p:bldLst></p:timing>`,
        }),
      ],
    }),
  );
  const rBroken = runNode(LINT_SLIDES_SCRIPT, [fBrokenDerived, '--original', fOrig, '--json']);
  assert.equal(rBroken.status, 1, '结构/timing 损坏绝不得被 --original 抑制');
  assert.equal(getSlideCheck(JSON.parse(rBroken.stdout), 'ooxml-repair-safety').status, 'fail');
});

test('lint-slides.mjs HTML 兼容轨: %H 归一化 <10pt + @contrast 合并与 @contrast-only', async () => {
  const fHtml = path.join(tmpDir, 'legacy-deck.html');
  await writeFile(
    fHtml,
    `<!doctype html><html><head><style>
/* @contrast --custom / --surface 5.5 自定义 */
:root { --surface: #FFFFFF; --ink: #141413; --custom: #111111; }
.slide { width: 960px; height: 540px; overflow: hidden; font-family: "Microsoft YaHei", sans-serif; }
.meta { font-size: 12px; }
.slide-body { font-size: 20px; }
</style></head><body><section class="slide"><h1>标题</h1><p class="slide-body">正文内容</p><footer class="meta">来源：测试</footer></section></body></html>`,
    'utf8',
  );
  const rOk = runNode(LINT_SLIDES_SCRIPT, [fHtml, '--json']);
  assert.equal(rOk.status, 0, `540px 舞台 12px (=12pt >=10pt) 应通过:\n${rOk.stdout}`);
  assert.equal(getSlideCheck(JSON.parse(rOk.stdout), 'font-size-floor').status, 'pass');

  const fHtmlMicro = path.join(tmpDir, 'legacy-deck-micro.html');
  await writeFile(
    fHtmlMicro,
    `<!doctype html><html><head><style>
:root { --surface: #FFFFFF; --ink: #141413; }
.slide { width: 960px; height: 540px; overflow: hidden; font-family: "Microsoft YaHei", sans-serif; }
.meta { font-size: 9px; }
.slide-body { font-size: 20px; }
</style></head><body><section class="slide"><h1>标题</h1><p class="slide-body">正文</p><footer class="meta">微缩</footer></section></body></html>`,
    'utf8',
  );
  const rMicro = runNode(LINT_SLIDES_SCRIPT, [fHtmlMicro, '--json']);
  assert.equal(rMicro.status, 1, '540px 舞台 9px (<10pt) 应 FAIL');

  const fHtmlMerge = path.join(tmpDir, 'legacy-deck-merge.html');
  await writeFile(
    fHtmlMerge,
    `<!doctype html><html><head><style>
/* @contrast --custom / --surface 5.5 自定义 */
:root { --surface: #FFFFFF; --ink: #CCCCCC; --custom: #111111; }
.slide { width: 960px; height: 540px; overflow: hidden; font-family: "Microsoft YaHei", sans-serif; }
.slide-body { font-size: 20px; }
</style></head><body><section class="slide"><h1>标题</h1><p class="slide-body">正文</p></section></body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_SLIDES_SCRIPT, [fHtmlMerge, '--json']).status, 1, 'HTML @contrast 默认应合并自动发现并拦截低对比 --ink');

  const fHtmlOnly = path.join(tmpDir, 'legacy-deck-only.html');
  await writeFile(
    fHtmlOnly,
    `<!doctype html><html><head><style>
/* @contrast-only */
/* @contrast --custom / --surface 5.5 自定义 */
:root { --surface: #FFFFFF; --ink: #CCCCCC; --custom: #111111; }
.slide { width: 960px; height: 540px; overflow: hidden; font-family: "Microsoft YaHei", sans-serif; }
.slide-body { font-size: 20px; }
</style></head><body><section class="slide"><h1>标题</h1><p class="slide-body">正文</p></section></body></html>`,
    'utf8',
  );
  assert.equal(runNode(LINT_SLIDES_SCRIPT, [fHtmlOnly, '--json']).status, 0, 'HTML @contrast-only 应仅测显式配对');
});

// ==================== 4. install-skills.mjs 测试 ====================

test('install-skills.mjs: 临时目录安装、--check 孤儿漂移检测与自动清理', async () => {
  const dest = path.join(tmpDir, 'skills-dest');
  const rInst = runNode(INSTALL_SCRIPT, ['--dest', dest]);
  assert.equal(rInst.status, 0, `首次安装应 Exit 0:\n${rInst.stdout}\n${rInst.stderr}`);

  const rCheck1 = runNode(INSTALL_SCRIPT, ['--dest', dest, '--check']);
  assert.equal(rCheck1.status, 0, `干净安装后 --check 应 Exit 0:\n${rCheck1.stdout}`);

  const orphanDir = path.join(dest, 'ui-anti-slop', 'stale-sub');
  const orphanFile = path.join(orphanDir, 'orphan.md');
  await mkdir(orphanDir, { recursive: true });
  await writeFile(orphanFile, '# stale orphan\n', 'utf8');

  const rCheck2 = runNode(INSTALL_SCRIPT, ['--dest', dest, '--check']);
  assert.equal(rCheck2.status, 1, '存在孤儿文件时 --check 必须 Exit 1');
  assert.match(rCheck2.stdout, /多余\/已移除孤儿文件.*orphan\.md/);

  const rPrune = runNode(INSTALL_SCRIPT, ['--dest', dest]);
  assert.equal(rPrune.status, 0, '重跑安装应自动清理孤儿文件');

  let orphanStillExists = true;
  try {
    await stat(orphanFile);
  } catch {
    orphanStillExists = false;
  }
  assert.equal(orphanStillExists, false, '孤儿文件应已被彻底删除');

  const rCheck3 = runNode(INSTALL_SCRIPT, ['--dest', dest, '--check']);
  assert.equal(rCheck3.status, 0, '清理后 --check 应恢复 Exit 0');
});

// ---------- 执行全部回归测试 ----------

async function main() {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ai-design-guide-test-'));
  let passed = 0;
  let failed = 0;

  console.log(`\n运行自动化回归测试（共 ${tests.length} 组，临时目录：${tmpDir}）`);
  console.log('------------------------------------------------------------');
  try {
    for (const t of tests) {
      try {
        await t.fn();
        passed += 1;
        console.log(`  [PASS] ${t.name}`);
      } catch (err) {
        failed += 1;
        console.error(`  [FAIL] ${t.name}`);
        console.error(`         ${err.message}`);
      }
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  console.log('------------------------------------------------------------');
  console.log(`汇总：共 ${tests.length} 组测试，通过 ${passed} 组，失败 ${failed} 组。`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(`回归测试套件运行异常：${err.message}`);
  process.exit(2);
});
