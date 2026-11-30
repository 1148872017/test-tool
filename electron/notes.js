'use strict';
/**
 * 笔记索引（只读）+ 导入 md
 *
 * 和用例、知识库同一套模式：md 是资产，平台只读不写。
 * 但笔记多一个动作：**导入 md** —— 把外部 md 移动进笔记目录，之后被扫描到。
 *
 * 为什么是「移动」不是「复制」：
 *   复制会产生两份真源（桌面一份、笔记目录一份），改了不同步。
 *   移动是「归档」语义，符合「把散落的 md 收进来」的实际动作。
 */
const fs = require('fs');
const path = require('path');
const knowledge = require('./knowledge');
const { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES, formatBytes } = require('./limits');

/** 归档/备份目录默认跳过 */
const SKIP_DIR_RE = /^(_archive|_review|_backup|\.)/i;

/**
 * 解析一份笔记 md。
 * 复用知识库的章节提取（## / ### 两级），但笔记的标题规则不同：
 *   - 有 `# 标题` → 用它
 *   - 没有 → 用文件名（去掉 .md）
 */
function parseNote(raw, filePath) {
  const doc = knowledge.parseDoc(raw, filePath);
  const baseName = path.basename(filePath).replace(/\.md$/i, '');
  // knowledge.parseDoc 在没有 h1 时已经回退到文件名，这里保持一致
  return {
    title: doc.title || baseName,
    meta: doc.meta,
    sections: doc.sections,
    body: doc.body,
    chars: doc.chars,
    lines: doc.lines
  };
}

/**
 * 扫描笔记目录
 *
 * 上限（深度 / 文件数 / 单文件字节）与知识库、用例同一套，见 limits.js。
 * 这里尤其要卡：笔记正文是**连 body 一起回传**的，指错目录就是几百 MB 过 IPC。
 *
 * @param {string} root
 * @param {{maxDepth?: number, maxFiles?: number, maxBytes?: number, maxTotalBytes?: number}} [opts]
 *        这几个 max* 只给测试注入小上限用
 */
function scanNotes(root, opts) {
  const options = opts || {};
  const maxDepth = Number(options.maxDepth) > 0 ? Number(options.maxDepth) : MAX_DEPTH;
  const maxFiles = Number(options.maxFiles) > 0 ? Number(options.maxFiles) : MAX_FILES;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_BYTES;
  const maxTotalBytes =
    Number(options.maxTotalBytes) > 0 ? Number(options.maxTotalBytes) : MAX_TOTAL_BYTES;

  const out = { root: root || '', notes: [], totalNotes: 0, errors: [], truncated: false, reasons: [] };
  if (!root) {
    out.error = '未配置笔记目录';
    return out;
  }
  if (!fs.existsSync(root)) {
    out.error = '目录不存在：' + root;
    return out;
  }

  /** 真正读完内容的 md 份数（MAX_FILES 卡的是它） */
  let scanned = 0;
  let skippedSize = 0;
  /** 已读进内存的累计正文字节数（MAX_TOTAL_BYTES 卡的是它） */
  let totalBytes = 0;
  /** 累计量触顶后要一路传上去把整棵树停掉（只在当前层 return 的话，上层循环还会继续读） */
  let totalHit = false;
  const addReason = (text) => {
    if (out.reasons.indexOf(text) < 0) out.reasons.push(text);
  };

  const walk = (dir, rel, depth) => {
    if (depth > maxDepth) {
      addReason('目录深度达到上限 ' + maxDepth + ' 层');
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      out.errors.push({ file: rel || '.', message: String((e && e.message) || e) });
      return;
    }
    for (const ent of entries) {
      // 到顶就地停：已扫到的照常返回，但 truncated + reasons 必须带出去（静默截断最坑人）
      if (totalHit) return;
      if (scanned >= maxFiles) {
        addReason('文件数达到上限 ' + maxFiles + ' 个');
        return;
      }
      const full = path.join(dir, ent.name);
      const relPath = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        if (SKIP_DIR_RE.test(ent.name)) continue;
        if (ent.name === 'node_modules') continue;
        walk(full, relPath, depth + 1);
        continue;
      }
      if (!/\.(md|markdown)$/i.test(ent.name)) continue;
      try {
        const stat = fs.statSync(full);
        // 先看大小再读：超限的直接跳过，不把整份正文读进内存（读了再判大小等于没限）
        if (stat.size > maxBytes) {
          skippedSize += 1;
          continue;
        }
        // 第三道闸：累计量。笔记是连 body 一起回传的，「份数 × 单文件」无界最要命，读之前先卡。
        if (totalBytes + stat.size > maxTotalBytes) {
          totalHit = true;
          addReason('累计正文达到上限 ' + formatBytes(maxTotalBytes) + '，剩余文件未索引');
          return;
        }
        const parsed = parseNote(fs.readFileSync(full, 'utf8'), full);
        totalBytes += stat.size;
        scanned += 1;
        out.notes.push({
          relPath,
          name: ent.name,
          dir: rel || '',
          fullPath: full,
          title: parsed.title,
          meta: parsed.meta,
          sections: parsed.sections,
          body: parsed.body,
          chars: parsed.chars,
          lines: parsed.lines,
          mtime: stat.mtimeMs,
          size: stat.size
        });
      } catch (e) {
        out.errors.push({ file: relPath, message: String((e && e.message) || e) });
      }
    }
  };

  walk(root, '', 0);
  out.notes.sort((a, b) => b.mtime - a.mtime);
  out.totalNotes = out.notes.length;
  if (skippedSize) addReason(skippedSize + ' 个文件超过 ' + formatBytes(maxBytes) + ' 被跳过');
  out.truncated = out.reasons.length > 0;
  return out;
}

/**
 * 导入 md：把外部文件**移动**进笔记目录。
 *
 * @param {string[]} files 源文件绝对路径
 * @param {string} root 笔记目录
 * @param {string} onConflict 'overwrite' | 'skip' | 'rename'
 * @returns {{moved: string[], skipped: string[], renamed: string[], errors: {file,message}[]}}
 */
function importNotes(files, root, onConflict) {
  const result = { moved: [], skipped: [], renamed: [], errors: [] };
  if (!root) {
    result.errors.push({ file: '', message: '未配置笔记目录' });
    return result;
  }
  if (!fs.existsSync(root)) {
    try {
      fs.mkdirSync(root, { recursive: true });
    } catch (e) {
      result.errors.push({ file: root, message: '创建笔记目录失败：' + ((e && e.message) || e) });
      return result;
    }
  }

  const mode = ['overwrite', 'skip', 'rename'].indexOf(onConflict) >= 0 ? onConflict : 'rename';

  for (const src of Array.isArray(files) ? files : []) {
    const from = String(src || '').trim();
    if (!from) continue;
    if (!fs.existsSync(from)) {
      result.errors.push({ file: from, message: '源文件不存在' });
      continue;
    }
    if (!/\.(md|markdown)$/i.test(from)) {
      result.errors.push({ file: from, message: '只支持 .md / .markdown' });
      continue;
    }

    const baseName = path.basename(from);
    let target = path.join(root, baseName);

    // 源文件已经在笔记目录里 → 跳过（避免自己移自己）
    if (path.resolve(from) === path.resolve(target)) {
      result.skipped.push(baseName);
      continue;
    }

    if (fs.existsSync(target)) {
      if (mode === 'skip') {
        result.skipped.push(baseName);
        continue;
      }
      if (mode === 'rename') {
        const stem = baseName.replace(/\.(md|markdown)$/i, '');
        const ext = path.extname(baseName);
        let i = 1;
        while (fs.existsSync(path.join(root, `${stem}-${i}${ext}`))) i++;
        target = path.join(root, `${stem}-${i}${ext}`);
        result.renamed.push(path.basename(target));
      }
      // overwrite 模式：直接覆盖
    }

    try {
      fs.renameSync(from, target);
      result.moved.push(path.basename(target));
    } catch (e) {
      // 跨盘符 rename 会失败（EXDEV），退化成「复制 + 删除」
      if (e && e.code === 'EXDEV') {
        try {
          fs.copyFileSync(from, target);
          fs.unlinkSync(from);
          result.moved.push(path.basename(target));
        } catch (e2) {
          result.errors.push({ file: from, message: String((e2 && e2.message) || e2) });
        }
      } else {
        result.errors.push({ file: from, message: String((e && e.message) || e) });
      }
    }
  }

  return result;
}

module.exports = { parseNote, scanNotes, importNotes };
