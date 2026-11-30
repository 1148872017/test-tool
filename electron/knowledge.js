'use strict';
/**
 * 知识库索引（只读）
 *
 * 和用例索引同一套思路：md 是资产，平台只读不写。
 * 但知识库的形态不同——它是「业务规则沉淀」，一份文档讲一个模块，
 * 所以索引粒度是「文档 + 章节」，不是「用例」。
 *
 * 支持：
 *   - 扫描目录（可配置），跳过 _archive / _review 这类归档目录
 *   - 提取标题、更新时间、章节树（## / ###）
 *   - 全文搜索（标题 + 正文）
 *   - 详情里按章节渲染 markdown
 */
const fs = require('fs');
const path = require('path');
const { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES, formatBytes } = require('./limits');

/** 归档/备份目录默认跳过：它们不是「当前有效」的知识 */
const SKIP_DIR_RE = /^(_archive|_review|_backup|\.)/i;

function stripBom(s) {
  return s && s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** 从文件头几行里找「更新时间」这类元信息 */
function extractMeta(lines) {
  const meta = { updatedAt: '', tags: [] };
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const line = lines[i];
    const m = /^>\s*(?:更新时间|更新日期|最后更新)[:：]\s*(.+)$/.exec(line.trim());
    if (m) {
      meta.updatedAt = m[1].trim();
      continue;
    }
    const t = /^>\s*(?:标签|tags?)[:：]\s*(.+)$/i.exec(line.trim());
    if (t) {
      meta.tags = t[1]
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return meta;
}

/**
 * 提取章节树。
 * 只认 ## 和 ###（知识库文档一般两级够用），#### 及更深归到最近的 ### 下。
 */
function extractSections(lines) {
  const sections = [];
  let cur = null;
  let curSub = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h2 = /^##\s+(.+)$/.exec(line);
    const h3 = /^###\s+(.+)$/.exec(line);

    if (h2) {
      cur = { title: h2[1].trim(), line: i + 1, children: [], body: [] };
      sections.push(cur);
      curSub = null;
      continue;
    }
    if (h3 && cur) {
      curSub = { title: h3[1].trim(), line: i + 1, body: [] };
      cur.children.push(curSub);
      continue;
    }
    if (curSub) curSub.body.push(line);
    else if (cur) cur.body.push(line);
  }

  // 去掉首尾空行，算字数
  const trim = (arr) => {
    let a = 0;
    let b = arr.length;
    while (a < b && !arr[a].trim()) a++;
    while (b > a && !arr[b - 1].trim()) b--;
    return arr.slice(a, b);
  };

  for (const s of sections) {
    s.body = trim(s.body);
    s.text = s.body.join('\n');
    for (const c of s.children) {
      c.body = trim(c.body);
      c.text = c.body.join('\n');
    }
  }
  return sections;
}

/** 解析一份知识库 md */
function parseDoc(raw, filePath) {
  const text = stripBom(String(raw || '')).replace(/\r\n/g, '\n');
  const lines = text.split('\n');

  const h1 = lines.find((l) => /^#\s+/.test(l));
  const title = h1 ? h1.replace(/^#\s+/, '').trim() : path.basename(filePath).replace(/\.md$/i, '');
  const meta = extractMeta(lines);
  const sections = extractSections(lines);

  // 正文（去掉一级标题和元信息引用块）
  const bodyStart = h1 ? lines.indexOf(h1) + 1 : 0;
  const body = lines.slice(bodyStart).join('\n');

  return {
    title,
    meta,
    sections,
    body,
    chars: text.length,
    lines: lines.length
  };
}

/** 扫描知识库目录 */
function scanKnowledge(root, opts) {
  const options = opts || {};
  /**
   * 上限默认取 limits.js 那组值，也允许调用方注入（options.maxDepth / maxFiles / maxBytes / maxTotalBytes）。
   * 为什么留这个口子：测试里要造「超过上限」的目录，真造 2000 份 md 得几秒，
   * 把上限调小到 3 同样能覆盖到截断分支；「深度到顶」这种形态在真实目录里更不好造。
   */
  const maxDepth = Number(options.maxDepth) > 0 ? Number(options.maxDepth) : MAX_DEPTH;
  const maxFiles = Number(options.maxFiles) > 0 ? Number(options.maxFiles) : MAX_FILES;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_BYTES;
  const maxTotalBytes =
    Number(options.maxTotalBytes) > 0 ? Number(options.maxTotalBytes) : MAX_TOTAL_BYTES;

  const out = { root: root || '', docs: [], totalDocs: 0, errors: [], truncated: false, reasons: [] };
  if (!root) {
    out.error = '未配置知识库目录';
    return out;
  }
  if (!fs.existsSync(root)) {
    out.error = '目录不存在：' + root;
    return out;
  }

  /** 真正读完内容的 md 份数：MAX_FILES 卡的是它，不是「扫到了多少条」（条数会被解析失败吃掉） */
  let scanned = 0;
  let skippedSize = 0;
  /** 已读进内存的累计正文字节数（MAX_TOTAL_BYTES 卡的是它） */
  let totalBytes = 0;
  /** 累计量触顶后要一路传上去把整棵树停掉（只在当前层 return 的话，上层循环还会继续读） */
  let totalHit = false;
  /** 同一条原因只记一次（递归里同一个上限会撞到很多次，别刷屏） */
  const addReason = (text) => {
    if (out.reasons.indexOf(text) < 0) out.reasons.push(text);
  };

  const walk = (dir, rel, depth) => {
    // 深度到顶就不再往下钻（连目录都不列了；下面每层还会再撞一次，所以原因只记一条）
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
      /**
       * 到顶就地停：已扫到的照常返回，但必须留下 truncated + 原因。
       * 静默少给结果 = 用户以为「库里就这么多」。
       */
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
        /**
         * 先看大小再读内容：超限的文件连 readFileSync 都不进。
         * 反过来（先读完再判大小）等于没限 —— 一份 200MB 的 md 该吃的内存早就吃掉了。
         */
        if (stat.size > maxBytes) {
          skippedSize += 1;
          continue;
        }
        /**
         * 第三道闸：累计量。单文件没超、份数没超，但「份数 × 单文件」仍是无界
         * （2000 × 512KB ≈ 1GB），所以要在**读之前**按累计值再卡一次。
         */
        if (totalBytes + stat.size > maxTotalBytes) {
          totalHit = true;
          addReason('累计正文达到上限 ' + formatBytes(maxTotalBytes) + '，剩余文件未索引');
          return;
        }
        const parsed = parseDoc(fs.readFileSync(full, 'utf8'), full);
        totalBytes += stat.size;
        scanned += 1;
        out.docs.push({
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
  out.docs.sort((a, b) => b.mtime - a.mtime);
  out.totalDocs = out.docs.length;
  // 大小跳过的条数要攒到最后才知道（每跳一份 +1），原因字段统一叫 reasons，与 codescan 一致
  if (skippedSize) addReason(skippedSize + ' 个文件超过 ' + formatBytes(maxBytes) + ' 被跳过');
  out.truncated = out.reasons.length > 0;
  return out;
}

module.exports = { parseDoc, scanKnowledge, extractSections, extractMeta };
