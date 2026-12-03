/**
 * 链式定位的检测与「CSS 改写建议」（v0.75.0）。
 *
 * ============================================================
 * 为什么需要它
 * ============================================================
 * 用户会把手写的链式定位粘进「快速识别」：
 *
 *   page.locator('.user-row').filter({ hasText: '张三' }).getByRole('button', { name: '编辑' })
 *
 * 老解析器只取**第一个** getByXxx，父级 `.locator('.user-row')` 整个丢掉，
 * 于是「张三那一行的编辑按钮」被解析成「页面上所有含张三的编辑按钮」——
 * **静默导入一条错的**，比不识别更危险。
 *
 * ============================================================
 * 为什么不能直接支持链式
 * ============================================================
 * 实时校验的机制是「把定位翻译成浏览器里能跑的 DOM 查询」（见 electron/sniffer/highlight.js
 * 的 locatorExpr）。而 `.filter()` / `.getByRole()` 是 **Playwright 库的 API**，
 * 不在浏览器里 —— 校验进程用的是裸 CDP，没有 Playwright 实例。
 *
 * 所以链式定位**能生成代码但不能校验**。与其偷偷降级，不如说清楚并给替代方案。
 *
 * ============================================================
 * CSS 改写建议的边界（这条最容易做过头）
 * ============================================================
 * 只建议**能保证语义接近**的改写，其余一律不给假建议：
 *
 *   ✅ .locator('.row').filter({hasText:'x'}).getByRole('button',{name:'y'})
 *      → .row:has-text("x") button:y
 *      （Playwright 的 filter 是「自身或后代含文本」，CSS 的 :has-text 平台实现也是这个语义）
 *
 *   ❌ .locator('.row').nth(2).getByRole(...)      —— nth 在中间，CSS 表达不了
 *   ❌ .locator('.a').filter({has: ...})           —— has 是「包含某元素」，CSS 的 :has 语义不同
 *   ❌ 多段 filter                                  —— 拼起来容易错，不如不给
 *
 * 给错建议比不给更糟：用户会以为「平台说这样等价」，然后定位到错元素。
 */

/**
 * 判断一段代码是不是「链式定位」。
 *
 * ============================================================
 * 关键区分：链式 vs 「单段 + 后缀」
 * ============================================================
 * 下面两种写法**看起来都像多段调用**，但语义完全不同：
 *
 *   ✅ 单段 + 后缀（正常路径，要导入）：
 *      page.getByRole(AriaRole.LINK, ...).nth(1)
 *      page.locator(".studyList a").filter(has_text="x")
 *      page.getByRole('button', {name:'登录'}).first()
 *      —— 只有一个**定位器**（getByXxx / locator），后面跟的是修饰（nth/first/last/filter）
 *
 *   ❌ 链式（要挑出来，不能导入）：
 *      page.locator('.user-row').filter({hasText:'张三'}).getByRole('button',{name:'编辑'})
 *      page.locator('.a').locator('.b')
 *      —— 有**两个及以上定位器**，父级条件会丢
 *
 * 所以判据不是「调用次数 ≥ 2」，而是「**定位器**出现 ≥ 2 次」。
 * 修饰调用（nth/first/last/filter）不算定位器 —— 它们只是给同一个定位器加条件，
 * 平台的后缀机制（|nth=1 / |has-text=x）本来就能表达。
 *
 * 这条区分是 v0.75.0 第一版做错的地方：按「调用次数」判，把
 * `getByRole(...).nth(1)` 也当成链式挑走了，导致 5 条老断言全红。
 */
const LOCATOR_CALLS = [
  /\bget_?[bB]y_?[A-Za-z_]+\s*\(/g, // getByRole / get_by_role / getByText...
  /\blocator\s*\(/g, // locator(...)
  /\bframe_?[lL]ocator\s*\(/g // frameLocator(...)
];

/** 修饰调用：只给定位器加条件，不算「另一个定位器」 */
const REFINE_CALLS = [/\bfilter\s*\(/g, /\bnth\s*\(/g, /\.first\s*\(/g, /\.last\s*\(/g];

/**
 * @returns {{ chained: boolean, locators: number, refines: number, calls: string[] }}
 */
function detectChain(text) {
  const s = String(text || '');
  const calls = [];
  let locators = 0;

  for (const re of LOCATOR_CALLS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      locators += 1;
      calls.push(m[0].replace(/\s*\($/, ''));
    }
  }

  let refines = 0;
  for (const re of REFINE_CALLS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      refines += 1;
      calls.push(m[0].replace(/\s*\($/, ''));
    }
  }

  /* 判据：定位器 ≥ 2 才算链式（修饰再多也只是同一个定位器的条件） */
  return { chained: locators >= 2, locators, refines, calls };
}

/** 从 `filter(...)` 里取 hasText（三种语言写法） */
function filterHasText(text) {
  const s = String(text || '');
  const m =
    /\bhas_?[tT]ext\s*[:=]\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\.setHasText\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : '';
}

/** 取第一个字符串字面量 */
function firstString(text) {
  const m = /(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(String(text || ''));
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : '';
}

/** 取 `name="x"` / `{name:'x'}` / `setName("x")` 里的可访问名 */
function accessibleName(text) {
  const s = String(text || '');
  const m =
    /\bname\s*[:=]\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\.setName\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : '';
}

/** 取 Java 的 AriaRole.BUTTON / Python 的 'button' / Node 的 'button' */
function roleOf(text) {
  const s = String(text || '');
  const java = /\bAriaRole\.([A-Za-z_]+)/.exec(s);
  if (java) return java[1].toLowerCase();
  return firstString(s);
}

/**
 * 尝试把链式定位改写成「平台能校验的 CSS 写法」。
 *
 * 只认这一种形状（其余返回 null，不给假建议）：
 *   .locator('<父级CSS>') [.filter({hasText:'<文本>'})] .getByRole('<角色>', {name:'<名称>'})
 *
 * @returns {{ ok: boolean, selector?: string, mode?: string, reason?: string }}
 */
function suggestCssRewrite(text) {
  const s = String(text || '');

  /* 只支持「父级 locator + 可选 filter + 末端 getByRole」这一种 */
  const parentM = /\blocator\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  if (!parentM) {
    return { ok: false, reason: '没找到父级 locator(...)，无法改写成 CSS' };
  }
  const parent = parentM[2].replace(/\\(['"\\])/g, '$1');

  /* 父级必须是纯 CSS（不能是 xpath= / // 开头 / 带 >> 链式） */
  if (/^xpath=/.test(parent) || parent.startsWith('//') || parent.startsWith('(/')) {
    return { ok: false, reason: '父级是 XPath，没法拼进 CSS 选择器' };
  }
  if (parent.indexOf('>>') >= 0) {
    return { ok: false, reason: '父级本身已经是链式（含 >>），不叠加改写' };
  }

  /* 末端必须是 getByRole */
  const roleAt = s.search(/\bget_?[bB]y_?[rR]ole\s*\(/);
  if (roleAt < 0) {
    return { ok: false, reason: '末端不是 getByRole，暂不支持这种组合的改写' };
  }
  const roleSeg = s.slice(roleAt);
  const role = roleOf(roleSeg);
  const name = accessibleName(roleSeg);
  if (!role) {
    return { ok: false, reason: '末端 getByRole 取不到角色' };
  }

  /* 中间只允许一个 filter({hasText})，别的（nth / has / 多段 filter）一律不给建议 */
  const between = s.slice(parentM.index + parentM[0].length, roleAt);
  const filterCount = (between.match(/\bfilter\s*\(/g) || []).length;
  if (filterCount > 1) {
    return { ok: false, reason: '有多段 filter，拼成 CSS 容易出错，不自动改写' };
  }
  if (/\.nth\s*\(|\.first\s*\(|\.last\s*\(/.test(between)) {
    return { ok: false, reason: '中间有 nth/first/last，CSS 表达不了「先取第 N 个再往下找」' };
  }
  if (/\bhas\s*[:=]/.test(between)) {
    return { ok: false, reason: 'filter 用了 has（包含某元素），CSS 的 :has 语义不同，不自动改写' };
  }

  const hasText = filterCount === 1 ? filterHasText(between) : '';
  if (filterCount === 1 && !hasText) {
    return { ok: false, reason: 'filter 里不是 hasText，暂不支持这种条件的改写' };
  }

  /* 拼：父级[:has-text("x")] 后代 角色:名称 */
  const parentPart = hasText ? parent + ':has-text("' + hasText.replace(/"/g, '\\"') + '")' : parent;
  const leaf = name ? role + ':' + name : role;

  return {
    ok: true,
    mode: 'css',
    selector: parentPart + ' ' + leaf,
    /*
     * 语义提示：CSS 的后代选择器是「内部」，Playwright 的 filter 是「自身或后代」。
     * 绝大多数情况等价，但嵌套同名容器时可能多匹配 —— 必须让用户知道。
     */
    note: hasText
      ? 'CSS 的后代选择器是「内部」，Playwright 的 filter 是「自身或后代」；嵌套同名容器时可能多匹配'
      : ''
  };
}

module.exports = { detectChain, suggestCssRewrite, filterHasText, roleOf, accessibleName };
