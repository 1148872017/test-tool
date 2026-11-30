/* 笔记索引 + 导入 md 测试 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseNote, scanNotes, importNotes } = require('../electron/notes.js');

const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra) });

/* ---------- 1. 解析 ---------- */
const md = `# 我的笔记

> 更新时间: 2026-11-18

## 一、背景

这是背景说明。

## 二、方案

### 2.1 方案 A

方案 A 的细节。

### 2.2 方案 B

方案 B 的细节。
`;

const parsed = parseNote(md, '/tmp/test.md');
check('提取标题', parsed.title === '我的笔记', parsed.title);
check('提取更新时间', /2026-11-18/.test(parsed.meta.updatedAt), parsed.meta);
check('提取章节', parsed.sections.length === 2, parsed.sections.length);
check('章节有子章节', parsed.sections[1].children.length === 2, parsed.sections[1].children);
check('章节正文非空', parsed.sections[0].text.indexOf('背景说明') >= 0, parsed.sections[0].text);
check('字数统计', parsed.chars > 50, parsed.chars);

// 没有 h1 时用文件名
const noH1 = parseNote('## 只有二级标题\n\n内容', '/tmp/文件名笔记.md');
check('没有 h1 时用文件名当标题', noH1.title === '文件名笔记', noH1.title);

/* ---------- 2. 扫描 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-notes-'));
const notesDir = path.join(tmp, 'notes');
fs.mkdirSync(notesDir, { recursive: true });
fs.writeFileSync(path.join(notesDir, 'a.md'), '# 笔记A\n\n内容A', 'utf8');
fs.writeFileSync(path.join(notesDir, 'b.md'), '# 笔记B\n\n内容B', 'utf8');
fs.mkdirSync(path.join(notesDir, '_archive'), { recursive: true });
fs.writeFileSync(path.join(notesDir, '_archive', 'old.md'), '# 旧笔记', 'utf8');
fs.writeFileSync(path.join(notesDir, 'ignore.txt'), 'not md', 'utf8');

const scan = scanNotes(notesDir);
check('扫到 2 篇笔记', scan.totalNotes === 2, scan.totalNotes);
check('跳过 _archive 目录', scan.notes.every((n) => n.dir.indexOf('_archive') < 0), scan.notes.map((n) => n.relPath));
check('跳过非 md 文件', scan.notes.every((n) => /\.md$/i.test(n.name)), scan.notes.map((n) => n.name));
check('没有扫描错误', scan.errors.length === 0, scan.errors);

/* ---------- 3. 导入 md ---------- */
const srcDir = path.join(tmp, 'desktop');
fs.mkdirSync(srcDir, { recursive: true });
const src1 = path.join(srcDir, '新笔记.md');
fs.writeFileSync(src1, '# 新笔记\n\n从桌面导入', 'utf8');

const imp1 = importNotes([src1], notesDir, 'rename');
check('导入成功', imp1.moved.length === 1, imp1);
check('源文件已移走', !fs.existsSync(src1), '源文件还在');
check('目标文件存在', fs.existsSync(path.join(notesDir, '新笔记.md')), fs.readdirSync(notesDir));

// 冲突：rename
const src2 = path.join(srcDir, '新笔记.md');
fs.writeFileSync(src2, '# 新笔记 v2', 'utf8');
const imp2 = importNotes([src2], notesDir, 'rename');
check('冲突时重命名', imp2.renamed.length === 1 && imp2.renamed[0] === '新笔记-1.md', imp2);

// 冲突：skip
const src3 = path.join(srcDir, '新笔记.md');
fs.writeFileSync(src3, '# 新笔记 v3', 'utf8');
const imp3 = importNotes([src3], notesDir, 'skip');
check('冲突时跳过', imp3.skipped.length === 1 && imp3.moved.length === 0, imp3);
check('跳过时源文件保留', fs.existsSync(src3), '源文件被删了');

// 冲突：overwrite
const src4 = path.join(srcDir, '新笔记.md');
fs.writeFileSync(src4, '# 新笔记 v4 覆盖版', 'utf8');
const imp4 = importNotes([src4], notesDir, 'overwrite');
check('冲突时覆盖', imp4.moved.length === 1, imp4);
const afterOverwrite = fs.readFileSync(path.join(notesDir, '新笔记.md'), 'utf8');
check('覆盖后内容是新版', afterOverwrite.indexOf('v4 覆盖版') >= 0, afterOverwrite.slice(0, 40));

// 非 md 文件被拒
const txt = path.join(srcDir, 'x.txt');
fs.writeFileSync(txt, 'not md', 'utf8');
const imp5 = importNotes([txt], notesDir, 'rename');
check('非 md 文件被拒绝', imp5.errors.length === 1 && /只支持/.test(imp5.errors[0].message), imp5);

// 源文件不存在
const imp6 = importNotes([path.join(srcDir, '不存在.md')], notesDir, 'rename');
check('源文件不存在报错', imp6.errors.length === 1 && /不存在/.test(imp6.errors[0].message), imp6);

// 目录不存在时自动创建
const newDir = path.join(tmp, 'auto-created');
const src7 = path.join(srcDir, 'auto.md');
fs.writeFileSync(src7, '# auto', 'utf8');
const imp7 = importNotes([src7], newDir, 'rename');
check('目录不存在时自动创建', imp7.moved.length === 1 && fs.existsSync(newDir), imp7);

// 导入后能被扫描到
const scan2 = scanNotes(notesDir);
check('导入后能被扫描到', scan2.totalNotes >= 4, scan2.totalNotes);

/* ---------- 4. 容错 ---------- */
const empty = scanNotes('');
check('未配置目录返回 error', !!empty.error, empty.error);
const bad = scanNotes(path.join(tmp, '不存在'));
check('目录不存在返回 error', !!bad.error, bad.error);

/* ---------- 5. 上限（截断）---------- */
/*
 * 上限值集中在 electron/limits.js（8 层 / 2000 个 / 512KB），
 * 这里用 options 注入小值覆盖截断分支：真造 2000 份 md 要几秒，
 * 「深度到顶」用真实语料更不好造。
 * 三条纪律逐条验：不抛错、truncated + reasons 要说清、已扫到的照常返回。
 */
const { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES } = require('../electron/limits.js');
check(
  'limits 有 MAX_DEPTH/MAX_FILES/MAX_BYTES/MAX_TOTAL_BYTES',
  MAX_DEPTH > 0 && MAX_FILES > 0 && MAX_BYTES > 0 && MAX_TOTAL_BYTES > 0,
  { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES }
);

const limTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-notes-limits-'));
const put = (rel, body) => {
  const full = path.join(limTmp, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, 'utf8');
  return full;
};

// a) 正常小目录：不截断，行为不变
put('small/a.md', '# 笔记A\n\n内容');
put('small/b.md', '# 笔记B\n\n内容');
const small = scanNotes(path.join(limTmp, 'small'));
check('小目录 truncated 为假', small.truncated === false && small.reasons.length === 0, small.reasons);
check('小目录照常出笔记', small.totalNotes === 2, small.totalNotes);

// b) 文件数到顶
for (let i = 0; i < 5; i++) put(`many/n${i}.md`, `# 第 ${i} 篇\n\n内容`);
const many = scanNotes(path.join(limTmp, 'many'), { maxFiles: 3 });
check('文件数超限 → truncated 为真', many.truncated === true, many.truncated);
check('文件数超限 → reasons 有内容', /文件数达到上限 3 个/.test(many.reasons.join('；')), many.reasons);
check('文件数超限 → 已扫到的照常返回', many.totalNotes === 3, many.totalNotes);
check('文件数超限 → 不抛错、不返回 error', !many.error, many.error);

// c) 单文件超大：跳过 + 不整份读入（笔记是连 body 一起回传的，这里最要紧）
const hugePath = put('big/huge.md', '# 大笔记\n\n' + 'x'.repeat(4096));
put('big/ok.md', '# 正常\n\n内容');
const readCalls = [];
const origRead = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  readCalls.push(String(p));
  return origRead.call(fs, p, ...rest);
};
let bigScan;
try {
  bigScan = scanNotes(path.join(limTmp, 'big'), { maxBytes: 1024 });
} finally {
  fs.readFileSync = origRead;
}
check('超大文件被跳过', bigScan.notes.every((n) => n.name !== 'huge.md'), bigScan.notes.map((n) => n.name));
check('超大文件没被整份读入', readCalls.indexOf(hugePath) < 0, readCalls);
check('超大文件记进 reasons', /超过 1KB 被跳过/.test(bigScan.reasons.join('；')), bigScan.reasons);
check('同目录正常文件照常返回', bigScan.notes.some((n) => n.name === 'ok.md'), bigScan.notes.map((n) => n.name));

// d) 深度到顶
put('deep/a.md', '# 根层\n\n内容');
put('deep/l1/l2/l3/deep.md', '# 深\n\n内容');
const deep = scanNotes(path.join(limTmp, 'deep'), { maxDepth: 2 });
check('深度超限 → truncated 为真', deep.truncated === true, deep.reasons);
check('深度超限 → reasons 有内容', /目录深度达到上限 2 层/.test(deep.reasons.join('；')), deep.reasons);
check('深度超限 → 深层文件没进来', deep.notes.every((n) => n.relPath !== 'l1/l2/l3/deep.md'), deep.notes.map((n) => n.relPath));
check('深度超限 → 浅层文件照常返回', deep.notes.some((n) => n.name === 'a.md'), deep.notes.map((n) => n.relPath));

// e) 累计总量到顶：份数没超、单文件没超，只有「份数 × 单文件」这道闸能拦住
const TOTAL_N = 12;
const TOTAL_BUDGET = 8192;
for (let i = 0; i < TOTAL_N; i++) {
  // 文件名等长（a..l）+ 正文等长 → 每份字节数一致，才能算准「应该读进去几份」
  put(`total/${String.fromCharCode(97 + i)}.md`, '# 等长正文\n\n' + 'x'.repeat(1100));
}
const perSize = fs.statSync(path.join(limTmp, 'total', 'a.md')).size;
const expectRead = Math.floor(TOTAL_BUDGET / perSize);
const totalReads = [];
const origRead2 = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  totalReads.push(String(p));
  return origRead2.call(fs, p, ...rest);
};
let totalScan;
try {
  totalScan = scanNotes(path.join(limTmp, 'total'), { maxTotalBytes: TOTAL_BUDGET });
} finally {
  fs.readFileSync = origRead2;
}
const totalDirReads = totalReads.filter((p) => p.indexOf(path.join(limTmp, 'total')) === 0);
check('累计总量超限 → truncated 为真', totalScan.truncated === true, totalScan.truncated);
check('累计总量超限 → reasons 有总量那条', /累计正文达到上限 8KB，剩余文件未索引/.test(totalScan.reasons.join('；')), totalScan.reasons);
check(
  '累计总量超限 → 已读到的份数 < 总份数',
  totalScan.totalNotes === expectRead && expectRead > 0 && totalScan.totalNotes < TOTAL_N,
  { got: totalScan.totalNotes, expect: expectRead, all: TOTAL_N }
);
check(
  '累计总量触顶后不再读文件（readFileSync 打点）',
  totalDirReads.length === expectRead && expectRead > 0 && totalDirReads.length < TOTAL_N,
  { reads: totalDirReads.length, expect: expectRead, all: TOTAL_N }
);

fs.rmSync(limTmp, { recursive: true, force: true });

fs.rmSync(tmp, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log('===== 笔记索引测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
