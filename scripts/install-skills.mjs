#!/usr/bin/env node
/**
 * install-skills.mjs — 确定性 Skill 打包与本地同步脚本（零依赖，Node 18+，无需 git）
 *
 * 从仓库根 skills/manifest.json 读取声明式文件映射，将每个 Skill 打包为完全自包含的
 * Antigravity Skill 目录（默认 ~/.gemini/config/skills/<skill>/），自动重写所有相对
 * Markdown 链接并拦截跨媒介域泄漏，写入 .skill-manifest.json 供漂移检测。
 *
 * 用法：
 *   node scripts/install-skills.mjs [--dest <dir>] [--skill <name>]... [--all] [--check] [--dry-run]
 */

import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SKILLS_DEST = path.join(os.homedir(), '.gemini', 'config', 'skills');

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export async function loadManifest(repoRoot = REPO_ROOT) {
  const manifestPath = path.join(repoRoot, 'skills', 'manifest.json');
  const raw = await readFile(manifestPath, 'utf8');
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object' || !data.skills || typeof data.skills !== 'object') {
    throw new Error(`无效的 manifest 格式：${manifestPath}`);
  }
  return data;
}

/**
 * 提取 Markdown 中所有非代码块（跳过围栏代码块与行内反引号）的内联链接：
 *   [label](target "optional title") / ![alt](target)
 * 返回数组项：{ line, start, end, fullMatch, rawInner, href, hasAngles, suffix }
 * 其中 start/end 是目标 URL（含可选 #anchor）在整个字符串中的精确字符区间。
 */
export function extractMarkdownLinks(text) {
  const links = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let li = 0; li < lineStarts.length; li += 1) {
    const lineStart = lineStarts[li];
    const lineEnd = li + 1 < lineStarts.length ? lineStarts[li + 1] - 1 : text.length;
    const rawLine = text.slice(lineStart, lineEnd);
    const trimmedCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    // 围栏代码块开关判断（``` 或 ~~~）
    const fenceMatch = trimmedCr.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && fenceMatch[2].trim() === '') {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (inFence) continue;

    // 单行字符级扫描：跳过行内反引号代码，再匹配 [label](...)
    let i = 0;
    const n = trimmedCr.length;
    while (i < n) {
      const ch = trimmedCr[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        let k = i;
        while (k < n && trimmedCr[k] === '`') k += 1;
        const tickCount = k - i;
        const closeIdx = findClosingBackticks(trimmedCr, k, tickCount);
        i = closeIdx === -1 ? k : closeIdx + tickCount;
        continue;
      }
      if (ch === '[') {
        const closeBracket = findClosingBracket(trimmedCr, i);
        if (closeBracket !== -1 && trimmedCr[closeBracket + 1] === '(') {
          const closeParen = findClosingParen(trimmedCr, closeBracket + 1);
          if (closeParen !== -1) {
            const innerStart = closeBracket + 2;
            const innerEnd = closeParen;
            const parsed = parseLinkDestination(trimmedCr.slice(innerStart, innerEnd));
            if (parsed) {
              links.push({
                line: li + 1,
                href: parsed.href,
                start: lineStart + innerStart + parsed.hrefStart,
                end: lineStart + innerStart + parsed.hrefEnd,
              });
            }
            i = closeParen + 1;
            continue;
          }
        }
      }
      i += 1;
    }
  }
  return links;
}

function findClosingBackticks(line, from, tickCount) {
  let j = from;
  while (j < line.length) {
    if (line[j] === '`') {
      let end = j;
      while (end < line.length && line[end] === '`') end += 1;
      if (end - j === tickCount) return j;
      j = end;
    } else {
      j += 1;
    }
  }
  return -1;
}

function findClosingBracket(line, openIdx) {
  let depth = 0;
  let j = openIdx;
  while (j < line.length) {
    const ch = line[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '`') {
      let k = j;
      while (k < line.length && line[k] === '`') k += 1;
      const closeIdx = findClosingBackticks(line, k, k - j);
      j = closeIdx === -1 ? k : closeIdx + (k - j);
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return j;
    }
    j += 1;
  }
  return -1;
}

function findClosingParen(line, openIdx) {
  let depth = 0;
  let inQuote = '';
  let inAngles = false;
  let j = openIdx;
  while (j < line.length) {
    const ch = line[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (inQuote) {
      if (ch === inQuote) inQuote = '';
      j += 1;
      continue;
    }
    if (inAngles) {
      if (ch === '>') inAngles = false;
      j += 1;
      continue;
    }
    if (ch === '<' && depth === 1) {
      inAngles = true;
      j += 1;
      continue;
    }
    if ((ch === '"' || ch === "'") && depth === 1) {
      inQuote = ch;
      j += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return j;
    }
    j += 1;
  }
  return -1;
}

function parseLinkDestination(rawInner) {
  let lead = 0;
  while (lead < rawInner.length && /\s/.test(rawInner[lead])) lead += 1;
  if (lead >= rawInner.length) return null;

  if (rawInner[lead] === '<') {
    const gt = rawInner.indexOf('>', lead + 1);
    if (gt === -1) return null;
    return {
      href: rawInner.slice(lead + 1, gt),
      hrefStart: lead + 1,
      hrefEnd: gt,
    };
  }

  let end = lead;
  while (end < rawInner.length && !/\s/.test(rawInner[end])) end += 1;
  return {
    href: rawInner.slice(lead, end),
    hrefStart: lead,
    hrefEnd: end,
  };
}

export function isExternalOrAnchorHref(href) {
  return !href || href.startsWith('#') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href);
}

export function splitHref(href) {
  const hashIdx = href.indexOf('#');
  const queryIdx = href.indexOf('?');
  let cut = href.length;
  if (hashIdx !== -1 && hashIdx < cut) cut = hashIdx;
  if (queryIdx !== -1 && queryIdx < cut) cut = queryIdx;
  return {
    filePart: href.slice(0, cut),
    suffix: href.slice(cut),
  };
}

export function rewriteMarkdownLinks(content, repoSrcPath, bundleDestPath, skillFilesMap, skillName) {
  const links = extractMarkdownLinks(content);
  if (links.length === 0) return content;

  const srcDir = path.posix.dirname(repoSrcPath);
  const destDir = path.posix.dirname(bundleDestPath);
  const replacements = [];

  for (const link of links) {
    if (isExternalOrAnchorHref(link.href)) continue;
    const { filePart, suffix } = splitHref(link.href);
    if (!filePart) continue;

    let decodedFilePart = filePart;
    try {
      decodedFilePart = decodeURIComponent(filePart);
    } catch {
      // keep raw
    }

    const resolvedRepoPath = path.posix.normalize(path.posix.join(srcDir, decodedFilePart));
    if (resolvedRepoPath.startsWith('..') || path.posix.isAbsolute(resolvedRepoPath)) {
      throw new Error(
        `[link-escape] Skill "${skillName}" 文件 "${repoSrcPath}" 第 ${link.line} 行链接 "${link.href}" 越出仓库根目录。`,
      );
    }

    const bundleTarget = skillFilesMap[resolvedRepoPath];
    if (!bundleTarget) {
      throw new Error(
        `[domain-isolation] Skill "${skillName}" 文件 "${repoSrcPath}" 第 ${link.line} 行链接 "${link.href}"（解析为 "${resolvedRepoPath}"）不在该 Skill 的 manifest 允许清单中，已拦截跨域泄漏或缺失文件。`,
      );
    }

    const newRel = path.posix.relative(destDir, bundleTarget) || path.posix.basename(bundleTarget);
    replacements.push({
      start: link.start,
      end: link.end,
      value: `${newRel}${suffix}`,
    });
  }

  if (replacements.length === 0) return content;

  // 从后向前替换，保持偏移稳定
  let out = content;
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const r = replacements[i];
    out = out.slice(0, r.start) + r.value + out.slice(r.end);
  }
  return out;
}

export async function buildSkillBundle(repoRoot, skillName, skillSpec) {
  const fileEntries = Object.entries(skillSpec.files || {});
  if (fileEntries.length === 0) {
    throw new Error(`Skill "${skillName}" 的 manifest files 为空。`);
  }

  const bundleFiles = new Map();
  const manifestRecords = {};

  for (const [repoRel, bundleRel] of fileEntries) {
    const absSrc = path.join(repoRoot, ...repoRel.split('/'));
    let rawBuf;
    try {
      rawBuf = await readFile(absSrc);
    } catch (err) {
      throw new Error(`Skill "${skillName}" 缺少源文件 "${repoRel}"：${err.message}`);
    }

    let outBuf = rawBuf;
    if (repoRel.toLowerCase().endsWith('.md')) {
      const text = rawBuf.toString('utf8');
      const rewritten = rewriteMarkdownLinks(text, repoRel, bundleRel, skillSpec.files, skillName);
      outBuf = Buffer.from(rewritten, 'utf8');
    }

    bundleFiles.set(bundleRel, outBuf);
    manifestRecords[bundleRel] = {
      source: repoRel,
      sha256: sha256(outBuf),
    };
  }

  // 确定性 .skill-manifest.json（按路径排序，无易变时间戳）
  const sortedFiles = {};
  for (const key of Object.keys(manifestRecords).sort()) {
    sortedFiles[key] = manifestRecords[key];
  }
  const skillManifestObj = {
    schemaVersion: 1,
    skill: skillName,
    domain: skillSpec.domain || 'general',
    generatedBy: 'scripts/install-skills.mjs',
    files: sortedFiles,
  };
  bundleFiles.set('.skill-manifest.json', Buffer.from(`${JSON.stringify(skillManifestObj, null, 2)}\n`, 'utf8'));

  return {
    files: bundleFiles,
    legacyRemove: Array.isArray(skillSpec.legacyRemove) ? skillSpec.legacyRemove : [],
  };
}

function assertInsideDir(baseDir, relPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...relPath.split('/'));
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`拒绝越界路径操作：${relPath}`);
  }
  return resolvedTarget;
}

async function fileExists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function listRelFiles(dir, baseDir = dir) {
  const results = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      results.push(...(await listRelFiles(abs, baseDir)));
    } else if (ent.isFile() || ent.isSymbolicLink()) {
      results.push(path.relative(baseDir, abs).split(path.sep).join('/'));
    }
  }
  return results;
}

async function pruneEmptyDirs(dir, rootDir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      await pruneEmptyDirs(path.join(dir, ent.name), rootDir);
    }
  }
  if (path.resolve(dir) === path.resolve(rootDir)) return;
  const remaining = await readdir(dir);
  if (remaining.length === 0) {
    await rmdir(dir);
  }
}

export async function syncSkill(repoRoot, destRoot, skillName, skillSpec, options = {}) {
  const { check = false, dryRun = false } = options;
  const { files, legacyRemove } = await buildSkillBundle(repoRoot, skillName, skillSpec);
  const skillDir = path.join(destRoot, skillName);

  const diffs = [];
  const written = [];
  const removed = [];
  const handledRemoval = new Set();

  for (const [bundleRel, expectedBuf] of files.entries()) {
    const targetPath = assertInsideDir(skillDir, bundleRel);
    let currentBuf = null;
    try {
      currentBuf = await readFile(targetPath);
    } catch {
      currentBuf = null;
    }

    const same = currentBuf !== null && sha256(currentBuf) === sha256(expectedBuf);
    if (!same) {
      diffs.push(currentBuf === null ? `缺失: ${bundleRel}` : `漂移: ${bundleRel}`);
      if (!check && !dryRun) {
        await mkdir(path.dirname(targetPath), { recursive: true });
        await writeFile(targetPath, expectedBuf);
        written.push(bundleRel);
      }
    }
  }

  for (const legacyRel of legacyRemove) {
    const targetPath = assertInsideDir(skillDir, legacyRel);
    if (await fileExists(targetPath)) {
      handledRemoval.add(legacyRel);
      diffs.push(`旧残留文件待清理: ${legacyRel}`);
      if (!check && !dryRun) {
        await rm(targetPath, { force: true });
        removed.push(legacyRel);
      }
    }
  }

  // 扫描目标目录中的多余/已移除孤儿文件（排除 manifest 清单内文件与 .skill-manifest.json）
  const existingRelFiles = await listRelFiles(skillDir);
  for (const rel of existingRelFiles.sort()) {
    if (rel === '.skill-manifest.json' || files.has(rel) || handledRemoval.has(rel)) continue;
    const targetPath = assertInsideDir(skillDir, rel);
    diffs.push(`多余/已移除孤儿文件: ${rel}`);
    if (!check && !dryRun) {
      await rm(targetPath, { force: true });
      removed.push(rel);
    }
  }

  if (!check && !dryRun && removed.length > 0) {
    await pruneEmptyDirs(skillDir, skillDir);
  }

  return {
    skillName,
    skillDir,
    totalFiles: files.size,
    diffs,
    written,
    removed,
  };
}

function parseArgs(argv) {
  const out = {
    dest: DEFAULT_SKILLS_DEST,
    skills: [],
    check: false,
    dryRun: false,
    help: false,
  };
  const takeValue = (flag, idx) => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('-')) {
      throw new Error(`参数 ${flag} 缺少有效取值`);
    }
    return val;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dest') {
      out.dest = path.resolve(takeValue(a, i));
      i += 1;
    } else if (a.startsWith('--dest=')) {
      const val = a.slice('--dest='.length).trim();
      if (!val) throw new Error('参数 --dest 缺少有效取值');
      out.dest = path.resolve(val);
    } else if (a === '--skill') {
      out.skills.push(takeValue(a, i));
      i += 1;
    } else if (a.startsWith('--skill=')) {
      const val = a.slice('--skill='.length).trim();
      if (!val) throw new Error('参数 --skill 缺少有效取值');
      out.skills.push(val);
    } else if (a === '--all') {
      // default behavior
    } else if (a === '--check') {
      out.check = true;
    } else if (a === '--dry-run') {
      out.dryRun = true;
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        '用法：',
        '  node scripts/install-skills.mjs [--dest <dir>] [--skill <name>]... [--all] [--check] [--dry-run]',
        '',
        `默认安装目标：${DEFAULT_SKILLS_DEST}`,
        '示例：',
        '  node scripts/install-skills.mjs',
        '  node scripts/install-skills.mjs --dest .agents/skills',
        '  node scripts/install-skills.mjs --skill ui-anti-slop --check',
      ].join('\n'),
    );
    process.exit(0);
  }

  const manifest = await loadManifest(REPO_ROOT);
  const allSkillNames = Object.keys(manifest.skills);
  const selected = args.skills.length > 0 ? args.skills : allSkillNames;

  for (const name of selected) {
    if (!manifest.skills[name]) {
      throw new Error(`manifest 中不存在 Skill "${name}"（可选：${allSkillNames.join(', ')}）`);
    }
  }

  const modeLabel = args.check ? '漂移校验 (--check)' : args.dryRun ? '演练 (--dry-run)' : '打包安装';
  console.log(`\nSkill ${modeLabel} -> ${args.dest}`);
  console.log('----------------------------------------');

  let hasDrift = false;
  for (const name of selected) {
    const res = await syncSkill(REPO_ROOT, args.dest, name, manifest.skills[name], {
      check: args.check,
      dryRun: args.dryRun,
    });
    if (args.check) {
      if (res.diffs.length === 0) {
        console.log(`  [同步] ${res.skillName}（${res.totalFiles} 个文件，零漂移）`);
      } else {
        hasDrift = true;
        console.log(`  [漂移] ${res.skillName}（${res.diffs.length} 处差异）：`);
        for (const d of res.diffs) console.log(`         - ${d}`);
      }
    } else if (args.dryRun) {
      console.log(`  [计划] ${res.skillName}（共 ${res.totalFiles} 个文件，变更 ${res.diffs.length} 项）`);
      for (const d of res.diffs) console.log(`         - ${d}`);
    } else {
      console.log(
        `  [完成] ${res.skillName} -> ${res.skillDir}（共 ${res.totalFiles} 个文件，写入 ${res.written.length}，清理旧文件 ${res.removed.length}）`,
      );
    }
  }
  console.log('----------------------------------------');

  if (args.check && hasDrift) {
    console.log('结果：存在漂移或缺失，请运行 node scripts/install-skills.mjs 同步。');
    process.exit(1);
  }
  console.log('结果：通过。');
  process.exit(0);
}

let isMain = false;
try {
  isMain = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  isMain = false;
}
if (isMain) {
  main().catch((err) => {
    console.error(`执行失败：${err.message}`);
    process.exit(1);
  });
}
