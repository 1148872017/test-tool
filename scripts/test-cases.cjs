const path = require('path');
const os = require('os');
/* 用例解析冒烟测试：直接跑真实用例目录，检查两种格式解析结果 */
const { scanCases } = require('../electron/cases.js');

const ROOT = process.env.CASES_ROOT || path.join(os.homedir(), 'Documents', '测试工作台', 'test_cases');
const res = scanCases(ROOT, {});
const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra) });

console.log('root =', res.root);
console.log('files =', res.totalFiles, ' cases =', res.totalCases, ' errors =', res.errors.length);
if (res.errors.length) console.log(res.errors.slice(0, 5));

// 不按文件名挑夹具：在整棵用例树里挑「结构最完整」的一条标准用例当样本
// （风险等级 / 类型 / 模块 / 分支 / 规则号 / 三维断言迹齐全）。
// 选不到完整样本 = 解析器或语料退化了，下面每条断言会直接失败，不会静默跳过。
let stdFile = null;
let stdCase = null;
let bestScore = -1;
for (const f of res.files) {
  for (const c of f.cases) {
    const assertions = Array.isArray(c.assertions) ? c.assertions : [];
    const covers = Array.isArray(c.covers) ? c.covers : [];
    const score =
      (c.risk ? 1 : 0) +
      (c.type ? 1 : 0) +
      (c.module ? 1 : 0) +
      (c.branch ? 1 : 0) +
      (covers.length ? 1 : 0) +
      Math.min(assertions.length, 3);
    if (score > bestScore) {
      bestScore = score;
      stdFile = f;
      stdCase = c;
    }
  }
}
check('找到标准 TC 文件', !!stdFile, res.files.map((f) => f.name).slice(0, 5));
if (stdFile) {
  const c = stdCase;
  check('标准 TC 解析出用例', stdFile.cases.length >= 1, stdFile.cases.length);
  check('标准 TC 提取风险等级', !!c.risk, c.risk);
  check('标准 TC 提取类型', !!c.type, c.type);
  check('标准 TC 核心路径标记是布尔值', typeof c.corePath === 'boolean', c.corePath);
  check('标准 TC 提取模块', !!c.module, c.module);
  check('标准 TC 提取分支', !!c.branch, c.branch);
  check('标准 TC 前置项 ≥1', c.pre.length >= 1, c.pre);
  check('标准 TC 操作非空', c.steps.length >= 1, c.steps);
  check('标准 TC 预期非空', c.expects.length >= 1, c.expects.map((e) => e.text.slice(0, 12)));
  check('标准 TC 断言迹拆成 3 维', c.assertions.length >= 3, c.assertions);
  check('标准 TC 断言含 UI 维', c.assertions.some((a) => a.dim === 'UI'), c.assertions);
  check('标准 TC 断言含 API 维', c.assertions.some((a) => a.dim === 'API'), c.assertions);
  check('标准 TC 覆盖规则提取到规则号', c.covers.length >= 1 && /^R\d/.test(c.covers[0]), c.covers);
  check('标准 TC 标题不带标签', c.title.indexOf('[') < 0 && c.title.indexOf('🛤') < 0, c.title);
  console.log('\n[标准 TC 样本]');
  console.log(JSON.stringify(c, null, 1).slice(0, 1400));
}

// 极简链路同样不按文件名挑：找第一份含 kind=chain 用例的文件
const chainFile = res.files.find((f) => f.cases.some((c) => c.kind === 'chain'));
check('找到极简链路文件', !!chainFile, res.files.map((f) => f.name).slice(0, 5));
if (chainFile) {
  const c = chainFile.cases.find((x) => x.kind === 'chain');
  check('极简链路解析出链路用例', chainFile.cases.length >= 1, chainFile.cases.length);
  check('极简链路 kind=chain', c.kind === 'chain', c.kind);
  check('极简链路 id 形如 C1/C2', /^C\d+$/.test(c.id), c.id);
  check('极简链路标签不串进标题', Array.isArray(c.tags) && c.tags.every((t) => c.title.indexOf('[' + t + ']') < 0), { tags: c.tags, title: c.title });
  check('极简链路前置非空', c.pre.length >= 1, c.pre);
  check('极简链路操作步骤非空', c.steps.length >= 1, c.steps.length);
  check('极简链路预期非空', c.expects.length >= 1, c.expects.length);
  check('极简链路检查项非空', c.checklist.length >= 1, c.checklist.length);
  check('极简链路覆盖流程已记', c.chainMeta.length >= 1 && c.chainMeta.some((m) => m.indexOf('覆盖') >= 0), c.chainMeta);
  check('极简链路标题干净', c.title.indexOf('[冒烟]') < 0, c.title);
  console.log('\n[极简链路 C1]');
  console.log(JSON.stringify(c, null, 1).slice(0, 1400));
}

const noCase = res.files.filter((f) => f.kind === 'doc');
check('默认不返回纯文档文件', noCase.length === 0, noCase.length);

const withDocs = scanCases(ROOT, { includeDocs: true });
check('includeDocs 能返回全部 md', withDocs.totalFiles > res.totalFiles, { all: withDocs.totalFiles, casesOnly: res.totalFiles });

/* ---------- 上限（截断）---------- */
/*
 * 上限值集中在 electron/limits.js（8 层 / 2000 个 / 512KB），
 * 这里用 options 注入小值覆盖截断分支（真造 2000 份 md 要几秒，深度形态更不好造）。
 * 三条纪律逐条验：不抛错、truncated + reasons 要说清、已扫到的照常返回。
 */
const fs = require('fs');
const { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES } = require('../electron/limits.js');
check(
  'limits 有 MAX_DEPTH/MAX_FILES/MAX_BYTES/MAX_TOTAL_BYTES',
  MAX_DEPTH > 0 && MAX_FILES > 0 && MAX_BYTES > 0 && MAX_TOTAL_BYTES > 0,
  { MAX_DEPTH, MAX_FILES, MAX_BYTES, MAX_TOTAL_BYTES }
);

/** 一份能解析出 1 条标准 TC 的最小 md */
const TC_MD = (n) => `## 模块A\n\n### 分支A\n\n#### [🟢][功能] 用小例 ${n}\n\n- 前置：无\n- 操作：打开页面\n- 预期：显示正常\n`;

const limTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-cases-limits-'));
const put = (rel, body) => {
  const full = path.join(limTmp, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body, 'utf8');
  return full;
};

// a) 正常小目录：不截断，行为不变
put('small/a.md', TC_MD(1));
put('small/b.md', TC_MD(2));
const small = scanCases(path.join(limTmp, 'small'), {});
check('小目录 truncated 为假', small.truncated === false && small.reasons.length === 0, small.reasons);
check('小目录照常出用例', small.totalCases === 2, small.totalCases);

// b) 文件数到顶
for (let i = 0; i < 5; i++) put(`many/n${i}.md`, TC_MD(i));
const many = scanCases(path.join(limTmp, 'many'), { maxFiles: 3 });
check('文件数超限 → truncated 为真', many.truncated === true, many.truncated);
check('文件数超限 → reasons 有内容', /文件数达到上限 3 个/.test(many.reasons.join('；')), many.reasons);
check('文件数超限 → 已扫到的照常返回', many.files.length === 3 && many.totalCases === 3, { files: many.files.length, cases: many.totalCases });
check('文件数超限 → 不抛错、不返回 error', !many.error, many.error);

// c) 单文件超大：跳过 + 不整份读入（一份 TC 几万字很常见，先看大小最要紧）
const hugePath = put('big/huge.md', TC_MD(9) + '\n' + 'x'.repeat(4096));
put('big/ok.md', TC_MD(8));
const readCalls = [];
const origRead = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  readCalls.push(String(p));
  return origRead.call(fs, p, ...rest);
};
let bigScan;
try {
  bigScan = scanCases(path.join(limTmp, 'big'), { maxBytes: 1024 });
} finally {
  fs.readFileSync = origRead;
}
check('超大文件被跳过', bigScan.files.every((f) => f.name !== 'huge.md'), bigScan.files.map((f) => f.name));
check('超大文件没被整份读入', readCalls.indexOf(hugePath) < 0, readCalls);
check('超大文件记进 reasons', /超过 1KB 被跳过/.test(bigScan.reasons.join('；')), bigScan.reasons);
check('同目录正常文件照常返回', bigScan.files.some((f) => f.name === 'ok.md'), bigScan.files.map((f) => f.name));

// d) 深度到顶
put('deep/a.md', TC_MD(7));
put('deep/l1/l2/l3/deep.md', TC_MD(6));
const deep = scanCases(path.join(limTmp, 'deep'), { maxDepth: 2 });
check('深度超限 → truncated 为真', deep.truncated === true, deep.reasons);
check('深度超限 → reasons 有内容', /目录深度达到上限 2 层/.test(deep.reasons.join('；')), deep.reasons);
check('深度超限 → 深层文件没进来', deep.files.every((f) => f.relPath !== 'l1/l2/l3/deep.md'), deep.files.map((f) => f.relPath));
check('深度超限 → 浅层文件照常返回', deep.files.some((f) => f.name === 'a.md'), deep.files.map((f) => f.relPath));

// e) 累计总量到顶：份数没超、单文件没超，只有「份数 × 单文件」这道闸能拦住
const TOTAL_N = 12;
const TOTAL_BUDGET = 8192;
for (let i = 0; i < TOTAL_N; i++) {
  // 文件名等长（a..l）+ 正文等长 → 每份字节数一致，才能算准「应该读进去几份」。
  // 正文必须撑到 ~1KB：太短的 md 12 份才 1KB，压根够不到 8KB 预算，这条测试就成了空转。
  const n = String.fromCharCode(97 + i);
  put(
    `total/${n}.md`,
    `## 模块A\n\n### 分支A\n\n#### [🟢][功能] 累计量用例 ${n}\n\n- 前置：无\n- 操作：打开页面\n- 预期：显示正常${'x'.repeat(1000)}\n`
  );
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
  totalScan = scanCases(path.join(limTmp, 'total'), { maxTotalBytes: TOTAL_BUDGET });
} finally {
  fs.readFileSync = origRead2;
}
const totalDirReads = totalReads.filter((p) => p.indexOf(path.join(limTmp, 'total')) === 0);
check('累计总量超限 → truncated 为真', totalScan.truncated === true, totalScan.truncated);
check('累计总量超限 → reasons 有总量那条', /累计正文达到上限 8KB，剩余文件未索引/.test(totalScan.reasons.join('；')), totalScan.reasons);
check(
  '累计总量超限 → 已读到的份数 < 总份数',
  totalScan.files.length === expectRead && expectRead > 0 && totalScan.files.length < TOTAL_N,
  { got: totalScan.files.length, expect: expectRead, all: TOTAL_N }
);
check(
  '累计总量触顶后不再读文件（readFileSync 打点）',
  totalDirReads.length === expectRead && expectRead > 0 && totalDirReads.length < TOTAL_N,
  { reads: totalDirReads.length, expect: expectRead, all: TOTAL_N }
);

fs.rmSync(limTmp, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log('\n===== 解析测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));

// ---------- 目录树（一级目录 / 二级文件名） ----------
const { buildCaseTree, inScope, ROOT_LABEL } = require('../shared/caseTree.js');
const tree = buildCaseTree(res.files);
check('目录树一级 = 目录数', tree.length === new Set(res.files.map((f) => f.dir || ROOT_LABEL)).size, tree.map((d) => d.name));
check('二级 = 该目录下的用例文件', tree.every((d) => d.files.length >= 1 && d.files.every((f) => f.name && f.relPath)), tree.map((d) => [d.name, d.files.length]));
check('二级条数之和 = 一级条数', tree.every((d) => d.files.reduce((s, f) => s + f.count, 0) === d.count), tree.map((d) => [d.name, d.count]));
check('全部条数之和 = totalCases', tree.reduce((s, d) => s + d.count, 0) === res.totalCases, { sum: tree.reduce((s, d) => s + d.count, 0), total: res.totalCases });
check('目录按条数从多到少', tree.every((d, i) => i === 0 || tree[i - 1].count >= d.count), tree.map((d) => d.count));
check('同一目录下文件按文件名排序', tree.every((d) => d.files.every((f, i) => i === 0 || d.files[i - 1].name.localeCompare(f.name, 'zh-Hans-CN') <= 0)));
check('根目录文件归到「（根目录）」而不是空名', (() => {
  const t = buildCaseTree([{ relPath: 'a.md', name: 'a.md', dir: '', cases: [{}] }]);
  return t.length === 1 && t[0].name === ROOT_LABEL && t[0].count === 1;
})(), buildCaseTree([{ relPath: 'a.md', name: 'a.md', dir: '', cases: [{}] }]));
check('同一目录下多份文件各自成二级（不合并）', (() => {
  const t = buildCaseTree([
    { relPath: '模块B卡券/TC_模块C券_20250109.md', name: 'TC_模块C券_20250109.md', dir: '模块B卡券', cases: [{}, {}] },
    { relPath: '模块B卡券/TC_模块B卡券_核销_20250210.md', name: 'TC_模块B卡券_核销_20250210.md', dir: '模块B卡券', cases: [{}] }
  ]);
  const names = t[0].files.map((f) => f.name);
  return t.length === 1 && t[0].name === '模块B卡券' && t[0].count === 3 && t[0].files.length === 2 &&
    names.indexOf('TC_模块C券_20250109.md') >= 0 && names.indexOf('TC_模块B卡券_核销_20250210.md') >= 0;
})(), buildCaseTree([{ relPath: 'x/y.md', name: 'y.md', dir: 'x', cases: [{}] }]));

const f1 = { relPath: '模块B卡券/TC_模块C券_20250109.md', dir: '模块B卡券' };
const f2 = { relPath: '模块B卡券/TC_模块B卡券_核销.md', dir: '模块B卡券' };
const f3 = { relPath: 'a.md', dir: '' };
check('不选目录 = 全都要', inScope(f1, '', '') && inScope(f3, '', ''));
check('选目录 = 整个目录', inScope(f1, '模块B卡券', '') && inScope(f2, '模块B卡券', '') && !inScope(f3, '模块B卡券', ''));
check('选文件 = 只看那个文件', inScope(f1, '模块B卡券', f1.relPath) && !inScope(f2, '模块B卡券', f1.relPath));
check('文件筛选优先于目录（不会自相矛盾）', inScope(f1, '别的目录', f1.relPath) === true);
check('根目录筛选能命中根文件', inScope(f3, ROOT_LABEL, '') && !inScope(f1, ROOT_LABEL, ''));
check('空 files / 脏数据不抛异常', (() => {
  try {
    buildCaseTree(null);
    buildCaseTree([null, { cases: [] }]);
    return true;
  } catch (e) {
    return false;
  }
})());

const failed2 = results.filter((r) => !r.ok);
console.log('\n===== 解析测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed2.length) + '/' + results.length + ' passed');
process.exit(failed2.length ? 1 : 0);