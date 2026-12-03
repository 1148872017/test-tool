'use strict';
/**
 * 链式定位的识别与改写建议测试（v0.75.0）。
 *
 * ============================================================
 * 为什么单独一个套件
 * ============================================================
 * 用户报过一个真事故：粘
 *   page.locator('.user-row').filter({ hasText: '张三' }).getByRole('button', { name: '编辑' })
 * 提示「识别成功并导入」，但入库的定位是
 *   button:编辑|has-text=张三
 * —— 父级 `.user-row` 整个丢了，语义从「张三那一行的编辑按钮」变成
 * 「页面上所有含张三的编辑按钮」。**静默导入一条错的，比不识别更危险。**
 *
 * 现在：识别到链式就挑出来，不导入，给用户三个选择（CSS 改写 / raw / 取消）。
 * 这个套件守的就是「不许再静默导入错的」和「不许给假建议」。
 *
 * 纯 unit 档：只读仓库文件 + 内存运算。
 */
const path = require('path');
const fs = require('fs');
const esbuild = require(path.join(__dirname, '..', 'node_modules', 'esbuild'));

const ROOT = path.join(__dirname, '..');

/* 用 bundle：playwrightSnippet 依赖 ./chainLocator，单独 transform 会找不到 */
const out = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'utils', 'playwrightSnippet.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent'
});
const tmpFile = path.join(require('os').tmpdir(), 'tt-snippet-' + process.pid + '.cjs');
fs.writeFileSync(tmpFile, out.outputFiles[0].text, 'utf8');
const { parsePlaywrightSnippet } = require(tmpFile);

const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra === undefined ? null : extra) });

const USER_CASE = "page.locator('.user-row').filter({ hasText: '张三' }).getByRole('button', { name: '编辑' })";

/* ============================================================
 * 1. 用户报的那条：不许再静默导入
 * ============================================================ */
{
  const r = parsePlaywrightSnippet(USER_CASE);
  check('🔴 链式不再静默导入（rows 为空）', r.rows.length === 0, r.rows);
  check('被收进 chains', r.chains.length === 1, r.chains.length);
  check('记录了链式段数（≥2）', r.chains[0] && r.chains[0].count >= 2, r.chains[0] && r.chains[0].count);
  check('给了 CSS 改写建议', !!(r.chains[0] && r.chains[0].suggestion), r.chains[0] && r.chains[0].reason);
  check(
    '建议内容是 .user-row:has-text("张三") button:编辑',
    r.chains[0] && r.chains[0].suggestion && r.chains[0].suggestion.selector === '.user-row:has-text("张三") button:编辑',
    r.chains[0] && r.chains[0].suggestion && r.chains[0].suggestion.selector
  );
  check('带语义提示（CSS 后代 vs Playwright filter）', !!(r.chains[0] && r.chains[0].suggestion && r.chains[0].suggestion.note), '');
}

/* ============================================================
 * 2. 单段定位：老行为不变
 * ============================================================ */
{
  const r = parsePlaywrightSnippet("page.getByRole('button', { name: '登录' })");
  check('单段进 rows', r.rows.length === 1, r.rows.length);
  check('单段不进 chains', r.chains.length === 0, r.chains.length);
  check('selector 正确', r.rows[0] && r.rows[0].selector === 'button:登录', r.rows[0]);

  const r2 = parsePlaywrightSnippet("page.locator('.btn')");
  check('单段 locator 不算链式', r2.chains.length === 0 && r2.rows.length === 1, { rows: r2.rows.length, chains: r2.chains.length });
}

/* ============================================================
 * 3. 混合粘贴：单段照常导入，链式单独列出（批量不中断）
 * ============================================================ */
{
  const MIXED = [
    "page.getByRole('button', { name: '登录' })",
    "page.locator('.row').filter({ hasText: 'x' }).getByRole('button', { name: '编辑' })",
    "page.getByLabel('用户名')"
  ].join('\n');
  const r = parsePlaywrightSnippet(MIXED);
  check('单段的 2 条正常导入', r.rows.length === 2, r.rows.length);
  check('链式的 1 条被挑出', r.chains.length === 1, r.chains.length);
  check('链式没混进 rows', r.rows.every((x) => x.selector.indexOf('row') < 0), r.rows);
}

/* ============================================================
 * 4. 三种语言写法都认
 * ============================================================ */
{
  const PY = "page.locator('.row').filter(has_text='李四').get_by_role('link', name='详情')";
  const rp = parsePlaywrightSnippet(PY);
  check('Python 链式被挑出', rp.chains.length === 1, rp.chains.length);
  check('Python 改写正确', rp.chains[0] && rp.chains[0].suggestion && rp.chains[0].suggestion.selector === '.row:has-text("李四") link:详情', rp.chains[0] && rp.chains[0].suggestion);

  const JAVA =
    'page.locator(".row").filter(new Locator.FilterOptions().setHasText("王五")).getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("保存"))';
  const rj = parsePlaywrightSnippet(JAVA);
  check('Java 链式被挑出', rj.chains.length === 1, rj.chains.length);
  check('Java 改写正确', rj.chains[0] && rj.chains[0].suggestion && rj.chains[0].suggestion.selector === '.row:has-text("王五") button:保存', rj.chains[0] && rj.chains[0].suggestion);
}

/* ============================================================
 * 5. 不给假建议（这条最重要：给错建议比不给更糟）
 * ============================================================ */
{
  const BAD = [
    ["page.locator('.row').nth(2).getByRole('button', { name: 'x' })", '中间有 nth'],
    ["page.locator('.row').filter({ hasText: 'a' }).filter({ hasText: 'b' }).getByRole('button', { name: 'x' })", '多段 filter'],
    ["page.locator('.row').filter({ has: page.locator('.x') }).getByRole('button', { name: 'x' })", 'filter 用 has'],
    ["page.locator('xpath=//div').getByRole('button', { name: 'x' })", '父级是 xpath'],
    ["page.locator('.a >> .b').getByRole('button', { name: 'x' })", '父级已是链式'],
    ["page.locator('.row').getByText('x')", '末端不是 getByRole']
  ];
  for (const [code, why] of BAD) {
    const r = parsePlaywrightSnippet(code);
    const c = r.chains[0];
    check('拒绝改写：' + why, c && c.suggestion === null, c && c.suggestion);
    check('拒绝时给出原因：' + why, !!(c && c.reason), c && c.reason);
  }
}

/* ============================================================
 * 6. 老行为没被破坏
 * ============================================================ */
{
  const OLD = [
    "page.getByRole('button', { name: '登录' }).click()",
    "page.locator('.studyList a').filter({ hasText: '面向对象' })"
  ].join('\n');
  const r = parsePlaywrightSnippet(OLD);
  check('带动作的单段仍正常导入', r.rows.length >= 1, r.rows.length);
  /*
   * v0.75.0 第二版修正：`locator(...).filter(...)` 是「单段 + 后缀」，
   * **不是**链式 —— filter 只是给同一个定位器加条件，平台的后缀机制
   * （|has-text=x）本来就能表达。判据是「定位器 ≥ 2」，不是「调用 ≥ 2」。
   * 第一版按调用次数判，把这类也挑走了，导致 5 条老断言全红。
   */
  check('locator + filter 是单段（不算链式）', r.chains.length === 0, r.chains.length);
  check('它的 filter 被收进后缀', r.rows.some((x) => x.selector.indexOf('has-text=') >= 0), r.rows);
}

/* ============================================================
 * 7. 界面接线（源码级断言：防止「逻辑写好了但没接上」）
 * ============================================================ */
{
  const editor = fs.readFileSync(path.join(ROOT, 'src', 'components', 'PageElementsEditor.tsx'), 'utf8');
  check('编辑器渲染链式清单', /codegen\.chains/.test(editor), '');
  check('有「用这条导入」按钮', /用这条导入/.test(editor), '');
  check('有「还是用原生表达式」按钮', /还是用原生表达式/.test(editor), '');
  check('说明「没法做实时校验」', /没法做实时校验/.test(editor), '');
  /*
   * 这条守的是一个真事故：openCodegen 里 setCodegen 是**整体替换**，
   * 加 chains 字段时漏了那一处，导致 codegen.chains 是 undefined，
   * 渲染 `codegen.chains.length` 直接抛 TypeError，整个编辑器白屏。
   */
  check(
    '🔴 openCodegen 的整体替换里带了 chains（漏了会白屏）',
    /setCodegen\(\{\s*open: true[^}]*chains: \[\]/.test(editor),
    ''
  );
  check('渲染处有兜底（chains || []）', /\(codegen\.chains \|\| \[\]\)/.test(editor), '');
}

/* ---------- 汇总 ---------- */
try {
  fs.unlinkSync(tmpFile);
} catch (e) {}

const failed = results.filter((r) => !r.ok);
console.log('===== 链式定位识别测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
