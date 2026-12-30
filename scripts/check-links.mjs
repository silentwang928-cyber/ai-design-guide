#!/usr/bin/env node
/**
 * check-links.mjs — 仓库链接完整性、DAG 域隔离、ASCII 文件名与本地 Skill 漂移校验器（零依赖，Node 18+）
 *
 * 校验 5 项硬规则：
 *   1. 仓库内全部 .md 文件的相对链接均指向真实存在的文件（跳过围栏/行内代码块）；
 *   2. FOUNDATION.md 作为纯叶节点，严禁向下链接到 domains/ 或 skills/；
 *   3. 媒介域隔离：domains/<A>/ 严禁跨链到 domains/<B>/，且每个 Skill 在 manifest 下可无错打包；
 *   4. 纯 ASCII 文件名纪律：根目录与 domains/、skills/、scripts/ 不出现非 ASCII 文件名；
 *   5. （可选 --installed [dir]）校验本地已安装 Skill 目录无断链、无旧残留文件且 SHA-256 零漂移。
 *
 * 用法：
 *   node scripts/check-links.mjs [--skill <name>]... [--installed [dir]]
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SKILLS_DEST,
  REPO_ROOT,
  buildSkillBundle,
  extractMarkdownLinks,
  isExternalOrAnchorHref,
  loadManifest,
  splitHref,
  syncSkill,
} from './install-skills.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'scratch', 'tmp', 'temp', 'local', 'output', 'dist', 'build']);

async function walkFiles(dir, baseDir = dir) {
  const results = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      results.push(...(await walkFiles(path.join(dir, ent.name), baseDir)));
    } else if (ent.isFile()) {
      const abs = path.join(dir, ent.name);
      const rel = path.relative(baseDir, abs).split(path.sep).join('/');
      results.push({ abs, rel });
    }
  }
  return results;
}

async function existsFile(absPath) {
  try {
    const st = await stat(absPath);
    return st.isFile();
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const out = {
    skills: [],
    checkInstalled: false,
    installedDir: DEFAULT_SKILLS_DEST,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--installed') {
      out.checkInstalled = true;
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        out.installedDir = path.resolve(argv[++i]);
      }
    } else if (a === '--skill') {
      out.skills.push(argv[++i]);
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  return out;
}

async function verifyMarkdownTreeLinks(rootDir, label, files, fails) {
  let checkedLinks = 0;
  for (const f of files) {
    if (!f.rel.toLowerCase().endsWith('.md')) continue;
    const text = await readFile(f.abs, 'utf8');
    const links = extractMarkdownLinks(text);
    const srcDir = path.posix.dirname(f.rel);

    for (const link of links) {
      if (isExternalOrAnchorHref(link.href)) continue;
      const { filePart } = splitHref(link.href);
      if (!filePart) continue;
      checkedLinks += 1;

      let decoded = filePart;
      try {
        decoded = decodeURIComponent(filePart);
      } catch {
        // keep raw
      }
      const resolved = path.posix.normalize(path.posix.join(srcDir, decoded));
      if (resolved.startsWith('..') || path.posix.isAbsolute(resolved)) {
        fails.push(`[${label}] ${f.rel}:${link.line} 相对链接越界：${link.href}`);
        continue;
      }
      const absTarget = path.join(rootDir, ...resolved.split('/'));
      if (!(await existsFile(absTarget))) {
        fails.push(`[${label}] ${f.rel}:${link.line} 断链：${link.href} -> ${resolved}（文件不存在）`);
        continue;
      }

      // DAG 叶节点规则：FOUNDATION.md 严禁指向 domains/ 或 skills/
      if (label === 'repo' && f.rel === 'FOUNDATION.md') {
        if (/^(?:domains|skills)\//.test(resolved)) {
          fails.push(`[DAG 隔离] FOUNDATION.md:${link.line} 禁止向下链接到 ${resolved}（纯叶节点规则）`);
        }
      }

      // 域间横向隔离：domains/<A>/ 严禁跨链到 domains/<B>/
      if (label === 'repo' && f.rel.startsWith('domains/')) {
        const myDomain = f.rel.split('/')[1];
        if (resolved.startsWith('domains/')) {
          const targetDomain = resolved.split('/')[1];
          if (myDomain && targetDomain && myDomain !== targetDomain) {
            fails.push(`[域隔离] ${f.rel}:${link.line} 禁止跨媒介域链接到 ${resolved}`);
          }
        }
      }
    }
  }
  return checkedLinks;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        '用法：',
        '  node scripts/check-links.mjs [--skill <name>]... [--installed [dir]]',
        '',
        '示例：',
        '  node scripts/check-links.mjs',
        '  node scripts/check-links.mjs --installed',
        '  node scripts/check-links.mjs --installed .agents/skills',
      ].join('\n'),
    );
    process.exit(0);
  }

  const fails = [];
  const passes = [];

  const repoFiles = await walkFiles(REPO_ROOT);

  // 1. 纯 ASCII 文件名纪律
  const nonAscii = repoFiles.filter((f) => !/^[\x20-\x7E]+$/.test(f.rel));
  if (nonAscii.length > 0) {
    for (const f of nonAscii) {
      fails.push(`[ASCII 命名] 检测到非 ASCII 路径：${f.rel}`);
    }
  } else {
    passes.push(`仓库文件名纯 ASCII 合规（共检查 ${repoFiles.length} 个文件）`);
  }

  // 2. 仓库内全量 Markdown 相对链接 + DAG 叶节点 + 域隔离校验
  const repoFailStart = fails.length;
  const repoLinkCount = await verifyMarkdownTreeLinks(REPO_ROOT, 'repo', repoFiles, fails);
  if (fails.length === repoFailStart) {
    passes.push(`仓库 Markdown 链接、FOUNDATION 叶节点与域隔离全部通过（共校验 ${repoLinkCount} 条相对链接）`);
  }

  // 3. Manifest 完整性 + 内存中打包链接重写测试
  const manifest = await loadManifest(REPO_ROOT);
  const allSkills = Object.keys(manifest.skills);
  const selectedSkills = args.skills.length > 0 ? args.skills : allSkills;

  for (const name of selectedSkills) {
    if (!manifest.skills[name]) {
      fails.push(`[manifest] 未知 Skill：${name}`);
      continue;
    }
    try {
      const bundle = await buildSkillBundle(REPO_ROOT, name, manifest.skills[name]);
      passes.push(`Skill "${name}" 清单完整且链接重写通过（${bundle.files.size} 个打包文件）`);
    } catch (err) {
      fails.push(`[bundle] ${err.message}`);
    }
  }

  // 4. 可选：校验本地已安装 Skill 目录（断链 + 哈希零漂移）
  if (args.checkInstalled) {
    for (const name of selectedSkills) {
      if (!manifest.skills[name]) continue;
      const skillDir = path.join(args.installedDir, name);
      try {
        const res = await syncSkill(REPO_ROOT, args.installedDir, name, manifest.skills[name], { check: true });
        if (res.diffs.length > 0) {
          for (const d of res.diffs) {
            fails.push(`[installed:${name}] ${d}`);
          }
        } else {
          passes.push(`本地已安装 Skill "${name}" SHA-256 零漂移（${skillDir}）`);
        }

        const installedFiles = await walkFiles(skillDir);
        const instFailStart = fails.length;
        const instLinks = await verifyMarkdownTreeLinks(skillDir, `installed:${name}`, installedFiles, fails);
        if (fails.length === instFailStart) {
          passes.push(`本地已安装 Skill "${name}" 内部相对链接全部有效（${instLinks} 条）`);
        }
      } catch (err) {
        fails.push(`[installed:${name}] ${err.message}`);
      }
    }
  }

  console.log(`\n仓库与 Skill 链接完整性校验：${REPO_ROOT}`);
  console.log('----------------------------------------');
  for (const p of passes) console.log(`  [通过] ${p}`);
  for (const f of fails) console.log(`  [失败] ${f}`);
  console.log('----------------------------------------');
  console.log(`汇总：通过 ${passes.length} 项，失败 ${fails.length} 项。`);
  process.exit(fails.length > 0 ? 1 : 0);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`校验运行失败：${err.message}`);
    process.exit(2);
  });
}
