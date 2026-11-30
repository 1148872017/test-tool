/* 知识库解析测试：跑真实知识库目录（KB_ROOT 环境变量） */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseDoc, scanKnowledge } = require('../electron/knowledge.js');

const ROOT = process.env.KB_ROOT || path.join(os.homedir(), 'Documents', '测试工作台', '知识库');
const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra) });

const res = scanKnowledge(ROOT);
console.log('root =', res.root);
console.log('docs =', res.totalDocs, ' errors =', res.errors.length);
if (res.errors.length) console.log(res.errors);

check('扫到知识库文档', res.totalDocs >= 10, res.totalDocs);
check('没有扫描错误', res.errors.length === 0, res.errors);

const byName = (part) => res.docs.find((d) => d.name.indexOf(part) >= 0);
// 按特征找：优先「业务规则沉淀」类文档，找不到就用第一篇有章节的
const notice =
  byName('业务规则沉淀') ||
  res.docs.find((d) => d.sections && d.sections.length >= 3) ||
  res.docs[0];

check('找到一篇有章节的文档', !!notice && notice.sections.length > 0, res.docs.map((d) => d.name).slice(0, 5));

if (notice) {
  check('提取标题', !!notice.title && notice.title.length > 0, notice.title);
  check('提取章节', notice.sections.length >= 1, notice.sections.length);
  check('章节标题非空', notice.sections.every((s) => s.title && s.title.length > 0), notice.sections.map((s) => s.title));
  check('章节带行号', notice.sections.every((s) => s.line > 0), notice.sections.map((s) => s.line));
  check('章节正文非空', notice.sections.some((s) => s.text.length > 10), notice.sections.map((s) => s.text.length));
  check('字数统计合理', notice.chars > 100, notice.chars);
  console.log('\n[模块I公告 章节]');
  for (const s of notice.sections) {
    console.log(`  ${s.title}  (${s.children.length} 子章节, ${s.text.length} 字)`);
  }
}

// 归档目录要跳过
const archived = res.docs.filter((d) => d.dir.indexOf('_archive') >= 0);
check('跳过 _archive 目录', archived.length === 0, archived.map((d) => d.relPath));

// 大文档
const big = res.docs.find((d) => d.chars > 30000);
check('能解析大文档（>3 万字）', !!big, res.docs.map((d) => d.chars).sort((a, b) => b - a).slice(0, 3));
if (big) {
  console.log(`\n[大文档] ${big.name}  ${big.chars} 字 / ${big.lines} 行 / ${big.sections.length} 章节`);
}

// 容错
const empty = parseDoc('', 'x.md');
check('空文件不抛异常', !!empty && empty.title === 'x', empty.title);

const noH2 = parseDoc('# 只有标题\n\n正文内容', 'y.md');
check('没有章节的文档也能解析', noH2.sections.length === 0 && noH2.body.indexOf('正文') >= 0, noH2);

const bad = scanKnowledge('D:\\不存在的知识库');
check('目录不存在返回 error', !!bad.error, bad.error);

// 性能
const t0 = Date.now();
scanKnowledge(ROOT);
const ms = Date.now() - t0;
console.log(`\n全量扫描耗时: ${ms}ms`);
check('全量扫描 1 秒内完成', ms < 1000, ms);

/* ---------- 上限（截断）---------- */
/*
 * 上限值集中在 electron/limits.js（8 层 / 2000 个 / 512KB），
 * 这里用 options 注入小值来覆盖截断分支：真造 2000 份 md 要几秒，
 * 而且「深度到顶」这种形态在真实语料里更不好造。
 * 三条纪律逐条验：不抛错、truncated + reasons 要说清、已扫到的照常返回。
 */
const { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES } = require('../electron/limits.js');
check(
  'limits 有 MAX_DEPTH/MAX_FILES/MAX_BYTES/MAX_TOTAL_BYTES',
  MAX_DEPTH > 0 && MAX_FILES > 0 && MAX_BYTES > 0 && MAX_TOTAL_BYTES > 0,
  { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES }
);

const limTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-kb-limits-'));
const put = (rel, body) => {
  const full = path.join(limTmp, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, 'utf8');
  return full;
};

// a) 正常小目录：不截断，行为不变
put('small/a.md', '# A\n\n## 章节\n\n正文');
put('small/b.md', '# B\n\n## 章节\n\n正文');
const small = scanKnowledge(path.join(limTmp, 'small'));
check('小目录 truncated 为假', small.truncated === false && small.reasons.length === 0, small.reasons);
check('小目录照常出文档', small.totalDocs === 2, small.totalDocs);

// b) 文件数到顶
for (let i = 0; i < 5; i++) put(`many/n${i}.md`, `# 第 ${i} 篇\n\n正文`);
const many = scanKnowledge(path.join(limTmp, 'many'), { maxFiles: 3 });
check('文件数超限 → truncated 为真', many.truncated === true, many.truncated);
check('文件数超限 → reasons 有内容', /文件数达到上限 3 个/.test(many.reasons.join('；')), many.reasons);
check('文件数超限 → 已扫到的照常返回', many.totalDocs === 3, many.totalDocs);
check('文件数超限 → 不抛错、不返回 error', !many.error, many.error);

// c) 单文件超大：跳过 + 不整份读入（给 readFileSync 打点，看它到底有没有被读过）
const hugePath = put('big/huge.md', '# 大文件\n\n' + 'x'.repeat(4096));
put('big/ok.md', '# 正常\n\n正文');
const readCalls = [];
const origRead = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  readCalls.push(String(p));
  return origRead.call(fs, p, ...rest);
};
let bigScan;
try {
  bigScan = scanKnowledge(path.join(limTmp, 'big'), { maxBytes: 1024 });
} finally {
  fs.readFileSync = origRead;
}
check('超大文件被跳过', bigScan.docs.every((d) => d.name !== 'huge.md'), bigScan.docs.map((d) => d.name));
check('超大文件没被整份读入', readCalls.indexOf(hugePath) < 0, readCalls);
check('超大文件记进 reasons', /超过 1KB 被跳过/.test(bigScan.reasons.join('；')), bigScan.reasons);
check('同目录正常文件照常返回', bigScan.docs.some((d) => d.name === 'ok.md'), bigScan.docs.map((d) => d.name));

// d) 深度到顶
put('deep/a.md', '# 根层\n\n正文');
put('deep/l1/l2/l3/deep.md', '# 深\n\n正文');
const deep = scanKnowledge(path.join(limTmp, 'deep'), { maxDepth: 2 });
check('深度超限 → truncated 为真', deep.truncated === true, deep.reasons);
check('深度超限 → reasons 有内容', /目录深度达到上限 2 层/.test(deep.reasons.join('；')), deep.reasons);
check('深度超限 → 深层文件没进来', deep.docs.every((d) => d.relPath !== 'l1/l2/l3/deep.md'), deep.docs.map((d) => d.relPath));
check('深度超限 → 浅层文件照常返回', deep.docs.some((d) => d.name === 'a.md'), deep.docs.map((d) => d.relPath));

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
  totalScan = scanKnowledge(path.join(limTmp, 'total'), { maxTotalBytes: TOTAL_BUDGET });
} finally {
  fs.readFileSync = origRead2;
}
const totalDirReads = totalReads.filter((p) => p.indexOf(path.join(limTmp, 'total')) === 0);
check('累计总量超限 → truncated 为真', totalScan.truncated === true, totalScan.truncated);
check('累计总量超限 → reasons 有总量那条', /累计正文达到上限 8KB，剩余文件未索引/.test(totalScan.reasons.join('；')), totalScan.reasons);
check(
  '累计总量超限 → 已读到的份数 < 总份数',
  totalScan.totalDocs === expectRead && expectRead > 0 && totalScan.totalDocs < TOTAL_N,
  { got: totalScan.totalDocs, expect: expectRead, all: TOTAL_N }
);
check(
  '累计总量触顶后不再读文件（readFileSync 打点）',
  totalDirReads.length === expectRead && expectRead > 0 && totalDirReads.length < TOTAL_N,
  { reads: totalDirReads.length, expect: expectRead, all: TOTAL_N }
);

fs.rmSync(limTmp, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log('\n===== 知识库解析测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
