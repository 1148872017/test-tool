/**
 * playwrightSnippet.ts —— 把 Playwright codegen 录制出来的代码解析成「页面元素」行。
 *
 * 为什么要有它（v0.54.1）：
 *   录元素交给 Playwright codegen（它比平台做得更好），
 *   但录完那一堆 `page.get_by_role("button", name="登录").click()` 还要人一条条敲进台账。
 *   这个小解析器把「录制 → 粘贴 → 自动入库」这一段接上。
 *
 * 只做一件事：认出**定位器**，忽略动作（click/fill/press...）。
 * 三种语法都认：
 *   Python `get_by_role("x", name="y")`
 *   Node   `getByRole('x', { name: 'y' })`
 *   Java   `getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("y"))`
 * Java 的定位器经常出现在断言行里（assertThat(...)），所以按「行内出现定位器就认」处理。
 *
 * 产出的行直接就是 PageElementsEditor 的存储格式：
 *   { name, mode, selector, desc }
 * 其中 mode ∈ 9 种定位方式，role 存成「角色:可访问名」（和 locatorModes 的约定一致）。
 */

import { detectChain, suggestCssRewrite } from './chainLocator';

export type ParsedRow = { name: string; mode: string; selector: string; desc: string };
/** 被忽略的一行：原文 + 为什么没认（v0.69 起回传给界面，不再只说「忽略 N 行」） */
export type IgnoredLine = { text: string; reason: string };

/**
 * 链式定位（v0.75.0）。
 *
 * 为什么单独列出来而不是直接导入：链式定位**能生成代码但不能实时校验**
 * （校验只能跑浏览器里的 DOM 查询，跑不了 Playwright 的 filter / getByRole）。
 * 老解析器只取第一个 getByXxx，父级整个丢掉 —— 于是「张三那一行的编辑按钮」
 * 变成「页面上所有含张三的编辑按钮」，**静默导入一条错的**。
 *
 * 现在：挑出来单独交给用户决定（按 raw 导入 / 用 CSS 改写建议 / 取消）。
 */
export type ChainItem = {
  /** 原始那一行 */
  text: string;
  /** 链式调用有几段 */
  count: number;
  /** 能改写成可校验的 CSS 时给出建议；不能就是 null（不给假建议） */
  suggestion: { selector: string; mode: string; note: string } | null;
  /** 不能改写时的原因 */
  reason: string;
};

export type ParseResult = {
  rows: ParsedRow[];
  skipped: number;
  duplicates: number;
  /** 被忽略的行明细（最多 8 条，界面只展示这些） */
  ignored: IgnoredLine[];
  /** v0.75.0：识别到但没导入的链式定位（界面要单独提示，不能静默丢） */
  chains: ChainItem[];
};

/**
 * 统计一段代码里未闭合的圆括号数量（正数=还差这么多右括号）。
 *
 * 必须跳过字符串里的括号：`page.locator('[data-x="(1)"]')` 里的括号不能算。
 * 这是「多行链式调用」能不能正确拼接的关键 —— v0.69 修的就是这个。
 */
function openParens(text: string): number {
  const s = String(text || '');
  let depth = 0;
  let quote = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote) {
      if (c === '\\') {
        i += 1;
        continue;
      }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
  }
  return depth;
}

/**
 * 把所有字符串字面量的**内容**抹掉（引号保留），用来判断「链式调用」而不被选择器骗。
 *
 * 为什么要这一步：CSS 类名天然长这样 —— `.first-item`、`.last-row`，甚至就叫 `.first`。
 *   `page.locator(".first-item").click()` 里的 `.first` 是**选择器内容**，不是「取第一个」；
 * 以前整行无边界地匹配 `.first`，定位值被改写成 `.first-item|first`，
 * 生成出来变成 `.locator(".first-item").first()` —— 和录制的根本不是同一个元素。
 * 加了边界 `(?![-\w])` 能挡住 `.first-item`；但 `.locator(".first")` 这种「整段就叫 first」的
 * 只能靠「不算字符串里的东西」来区分，所以这里统一抹一遍。
 */
function withoutStrings(text: string): string {
  const s = String(text || '');
  let out = '';
  let quote = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote) {
      if (c === '\\') {
        out += '  ';
        i += 1;
        continue;
      }
      if (c === quote) {
        quote = '';
        out += c;
        continue;
      }
      out += ' ';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += c;
      continue;
    }
    out += c;
  }
  return out;
}

/**
 * 把源码切成「逻辑行」—— 跨行的链式调用合并成一条（v0.69）。
 *
 * 起因（用户实测）：
 *   Locator loc2 = page.locator(".studyList a")
 *        .filter(new Locator.FilterOptions().setHasText("面向对象"));
 * 以前按物理行处理，第一行能认出 `.studyList a`，第二行的 `.filter(...)` 被当成
 * 「动作」丢掉 —— 结果是**一个缺了过滤条件的元素**，比完全不识别更危险。
 *
 * 拼接规则（两条，任一成立就继续吃下一行）：
 *   1. 当前累积的括号还没闭合；
 *   2. 下一行以 `.` 开头（链式调用换行）。
 */
function joinLogicalLines(src: string): string[] {
  const physical: string[] = [];
  for (const raw of String(src || '').split(/\r?\n/)) {
    const t = raw.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    physical.push(t);
  }

  const out: string[] = [];
  let i = 0;
  while (i < physical.length) {
    let buf = physical[i];
    i += 1;
    while (i < physical.length) {
      const next = physical[i];
      const needMore = openParens(buf) > 0 || next.startsWith('.');
      if (!needMore) break;
      buf += ' ' + next;
      i += 1;
    }
    out.push(buf);
  }
  return out;
}


/** 定位方式 → 该方式在代码里的写法（Python 的 get_by_x 与 Node 的 getByX 都收） */
const MODE_CALLS: Array<{ mode: string; re: RegExp }> = [
  { mode: 'testid', re: /\bget_?[bB]y_?[tT]est_?[iI]d\s*\(/ },
  { mode: 'role', re: /\bget_?[bB]y_?[rR]ole\s*\(/ },
  { mode: 'label', re: /\bget_?[bB]y_?[lL]abel\s*\(/ },
  { mode: 'placeholder', re: /\bget_?[bB]y_?[pP]laceholder\s*\(/ },
  { mode: 'alttext', re: /\bget_?[bB]y_?[aA]lt_?[tT]ext\s*\(/ },
  { mode: 'title', re: /\bget_?[bB]y_?[tT]itle\s*\(/ },
  { mode: 'text', re: /\bget_?[bB]y_?[tT]ext\s*\(/ },
  { mode: 'css', re: /\bget_?[bB]y_?[cC]ss\s*\(/ }
];

/** 取第一个字符串字面量（单/双引号都认，忽略三引号与转义里的引号） */
function firstString(text: string): string {
  const m = /(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(text);
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : '';
}

/**
 * 取 `name="登录"` / `{ name: '登录' }` / Java `setName("登录")` 里的可访问名。
 *
 * 三种写法分别是 Python / Node / Java codegen 的产物；
 * Java 的 `new Page.GetByRoleOptions().setName("…")` 最容易漏，漏了就只剩角色、丢了名字。
 */
function accessibleName(text: string): string {
  const py = /\bname\s*=\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(text);
  if (py) return py[2].replace(/\\(['"\\])/g, '$1');
  const js = /\bname\s*:\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(text);
  if (js) return js[2].replace(/\\(['"\\])/g, '$1');
  const java = /\bsetName\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(text);
  if (java) return java[2].replace(/\\(['"\\])/g, '$1');
  return '';
}

/**
 * Java codegen 的角色是枚举而不是字符串：
 *   page.getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("登录"))
 * 这里把 `AriaRole.BUTTON` 取成 `button`，和 Python/JS 的「角色:可访问名」口径一致。
 */
function ariaRoleOf(text: string): string {
  const m = /\bAriaRole\.([A-Za-z_]+)/.exec(text);
  return m ? m[1].toLowerCase() : '';
}

/**
 * 从一段定位器代码里抽出「过滤条件」后缀（v0.66）。
 *
 * 背景（这是本模块最重要的一次改动）：
 *   codegen 录出来的是**精确定位**：
 *     getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("登录").setExact(true))
 *     page.locator(".studyList a", new Locator.LocatorOptions().setHasText("面向对象"))
 *   但平台以前只留 role + name，`setExact` / `setHasText` / `.nth(1)` 全被丢掉 ——
 *   于是「页面上的那一个」在入库后变成「这一类」，生成出来当然定位不唯一。
 *
 * 现在把这些条件编码成 selector 的 `|` 后缀（格式定义见 shared/locatorModes.js）：
 *   setExact(true)      → |exact
 *   setDisabled(true)   → |disabled
 *   setChecked(true)    → |checked
 *   setDescription("x") → |description=x
 *   .filter(has_text="x") / setHasText("x") → |has-text=x
 *   .nth(1)             → |nth=1
 *   .first / .last      → |first / |last
 *
 * 三种语言写法都认（Python 关键字参数 / Node 对象字面量 / Java setter 链）。
 */
function refineSuffixes(text: string): string[] {
  const out: string[] = [];
  const s = String(text || '');

  /** 布尔值：Python 是 True/False，Node 是 true/false，Java setter 里也是 true/false */
  const isTrue = (v: string) => !/^\s*(?:false|False)\s*$/.test(v);
  const isFalse = (v: string) => /^\s*(?:false|False)\s*$/.test(v);

  /* ---- exact / disabled / checked：三语言三种写法 ---- */
  const boolOpts: Array<{ key: string; py: RegExp; js: RegExp; java: RegExp }> = [
    {
      key: 'exact',
      py: /\bexact\s*=\s*(True|False|true|false)\b/,
      js: /\bexact\s*:\s*(true|false)\b/,
      java: /\.setExact\s*\(\s*(true|false)\s*\)/
    },
    {
      key: 'disabled',
      py: /\bdisabled\s*=\s*(True|False|true|false)\b/,
      js: /\bdisabled\s*:\s*(true|false)\b/,
      java: /\.setDisabled\s*\(\s*(true|false)\s*\)/
    },
    {
      key: 'checked',
      py: /\bchecked\s*=\s*(True|False|true|false)\b/,
      js: /\bchecked\s*:\s*(true|false)\b/,
      java: /\.setChecked\s*\(\s*(true|false)\s*\)/
    }
  ];

  for (const opt of boolOpts) {
    const m = opt.py.exec(s) || opt.js.exec(s) || opt.java.exec(s);
    if (!m) continue;
    const val = m[1];
    // 只有 true 才值得记：`exact=false` 就是默认行为，写上去反而噪音
    if (isFalse(val)) continue;
    if (isTrue(val)) out.push(opt.key);
  }

  /* ---- description：仅 role 支持，且必须带值 ---- */
  const desc =
    /\bdescription\s*=\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\bdescription\s*:\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\.setDescription\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  if (desc && desc[2]) out.push('description=' + desc[2].replace(/\\(['"\\])/g, '$1'));

  /* ---- 文本过滤：filter(has_text=) / filter({hasText:}) / setHasText() ---- */
  const hasText =
    /\bhas_text\s*=\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\bhasText\s*:\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\.setHasText\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s) ||
    // 第二种参数形式：locator(css, options.setHasText(...))
    /\.setHasText\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  if (hasText && hasText[2]) out.push('has-text=' + hasText[2].replace(/\\(['"\\])/g, '$1'));

  const hasNotText =
    /\bhas_not_text\s*=\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\bhasNotText\s*:\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/.exec(s) ||
    /\.setHasNotText\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(s);
  if (hasNotText && hasNotText[2]) out.push('has-not-text=' + hasNotText[2].replace(/\\(['"\\])/g, '$1'));

  /* ---- 位置：.nth(N) / .first() / .last() / .first（Python 属性） ----
   *
   * 只看「字符串之外」的代码（withoutStrings）：CSS 里的 `.first-item` / `.last-row`
   * 不是位置调用。边界 `(?![-\w])` 再挡一道 —— `.firstChild`、`.first-item` 都不算，
   * 而 `.first()` / `.first`（Python 属性）后面接 `.`、`(` 或行尾都还能正确命中。
   */
  const code = withoutStrings(s);
  const nth = /\.nth\s*\(\s*(\d+)\s*\)/.exec(code);
  if (nth) out.push('nth=' + nth[1]);
  else if (/\.first\s*(?:\(\s*\))?(?![-\w])/.test(code)) out.push('first');
  else if (/\.last\s*(?:\(\s*\))?(?![-\w])/.test(code)) out.push('last');

  return out;
}

/** 把后缀拼到 selector 尾部（已有同名后缀就不重复加） */
function withRefine(selector: string, suffixes: string[]): string {
  if (!suffixes.length) return selector;
  const existing = String(selector || '');
  const add = suffixes.filter((suf) => {
    const key = suf.split('=')[0];
    // 已经带同 key 的后缀（比如用户自己写了 |nth=0）就不覆盖
    return !new RegExp('\\|' + key + '(?:=|$)').test(existing);
  });
  if (!add.length) return existing;
  return existing + '|' + add.join('|');
}

/**
 * 把一段描述文字收成一个能当变量名用的 name。
 *
 * 台账里的 name 会进生成的 POM，所以必须是合法标识符：
 *   中文/空格/标点一律当分隔符，最后兜底成 el1 / el2。
 */
export function toIdentifier(raw: string, fallbackIndex: number): string {
  const parts = String(raw || '')
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // 纯中文没有可用的 ascii 标识符：用 elN 兜底（用户自己会改名）
  const ascii = parts
    .map((p) => p.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
    .map((p, i) => (i === 0 ? p[0].toLowerCase() + p.slice(1) : p[0].toUpperCase() + p.slice(1)))
    .join('');
  const name = ascii || 'el' + fallbackIndex;
  return /^[A-Za-z_]/.test(name) ? name : 'el' + fallbackIndex;
}

/**
 * Java / Python 关键字。
 *
 * 为什么单独挡一道：`class` / `new` / `import` / `for` 当元素名很常见（英文页面就这么起名），
 * 但它们不能当方法名 —— `def class(self)` 直接语法错误，`public Locator class()` 编译不过。
 * 补个下划线是最省事、且一眼看得出「这是被处理过的名字」的合法化手段。
 */
const RESERVED_WORDS = [
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native',
  'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void',
  'volatile', 'while',
  'and', 'as', 'def', 'del', 'elif', 'except', 'from', 'global', 'in', 'is', 'lambda',
  'nonlocal', 'not', 'or', 'pass', 'raise', 'self', 'with', 'yield'
];

/**
 * 台账里的元素名 → 生成代码里的方法名。
 *
 * **必须和 shared/codegen.js 的 elementIdentBase 逐字一致**：这里是预览/校验用的，
 * 那边是真产物。两边一漂，用户就会看到「预览说 login、生成出来是 框」，
 * 或者「预览说要加 login2、生成里压根没有后缀」—— 这种不一致比不好看严重得多。
 *
 * @param index 1 起的行号（纯中文拼不出 ascii 时用它兜底 elN）
 */
export function elementIdentifier(raw: string, index: number): string {
  const name = toIdentifier(raw, index);
  return RESERVED_WORDS.indexOf(name) >= 0 ? name + '_' : name;
}

/** 这个字符串能不能原样当 Java/Python 方法名（中文也挡：生成器会把中文转掉） */
export function isLegalIdentifier(raw: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(raw || '').trim());
}

/**
 * 元素名的即时校验：合法返回空串，有问题返回一句人话（直接贴在输入框下面）。
 *
 * @param index 1 起行号
 * @param taken 前面几行已经占用的标识符（只用于提示重名，真正加后缀在生成器里做）
 */
export function elementNameIssue(raw: string, index: number, taken: string[]): string {
  const s = String(raw || '').trim();
  if (!s) return '还没填名称：生成时会用 el' + index + ' 占位，代码里很难认';
  const id = elementIdentifier(s, index);
  if (!isLegalIdentifier(s)) {
    return '「' + s + '」不能当方法名（只收字母/数字/下划线，不能中文、空格、符号、数字开头）：生成时会改成 ' + id;
  }
  if (RESERVED_WORDS.indexOf(s) >= 0) return '「' + s + '」是 Java/Python 关键字：生成时会改成 ' + id;
  if (id !== s) return '会按小驼峰改写成 ' + id + '（生成的代码里用这个名字）';
  const at = taken.indexOf(id);
  if (at >= 0) return '和第 ' + (at + 1) + ' 行重名：生成时会改成 ' + id + '2（不改的话一个覆盖另一个）';
  return '';
}

/**
 * 解析一段 codegen 代码。
 *
 * @param text 用户从 codegen 录制器里复制出来的代码
 * @returns rows（已去重）/ skipped（没认出来的行数）/ duplicates（重复的定位器）
 *          / ignored（没认出来的行：原文 + 原因，界面用来告诉用户「忽略了什么」）
 */
export function parsePlaywrightSnippet(text: string): ParseResult {
  const src = String(text || '');
  const rows: ParsedRow[] = [];
  const seen = new Set<string>();
  const ignored: IgnoredLine[] = [];
  const chains: ChainItem[] = [];
  let duplicates = 0;
  let skipped = 0;

  /** 记一条忽略明细（只留前 8 条：界面用不了更多，也不该刷屏） */
  const noteIgnored = (line: string, reason: string) => {
    if (ignored.length < 8) ignored.push({ text: line.slice(0, 160), reason });
  };

  for (const line of joinLogicalLines(src)) {
    /**
     * v0.75.0：链式定位先挑出来，**不按单段解析**。
     *
     * 老逻辑只取第一个 getByXxx，父级 `.locator('.user-row')` 整个丢掉 ——
     * 「张三那一行的编辑按钮」被解析成「页面上所有含张三的编辑按钮」，
     * 静默导入一条错的。这里改成：识别到链式就单独收集，交给界面提示用户。
     */
    const chain = detectChain(line);
    if (chain.chained) {
      const sug = suggestCssRewrite(line);
      chains.push({
        text: line.slice(0, 300),
        count: chain.locators,
        suggestion: sug.ok ? { selector: sug.selector || '', mode: sug.mode || 'css', note: sug.note || '' } : null,
        reason: sug.ok ? '' : sug.reason || '暂不支持这种链式组合'
      });
      continue;
    }

    let mode = '';
    // 没认出定位值时，尽量给出**具体**原因（比统一一句「没找到定位器」有用得多）
    let skipReason = '';
    for (const item of MODE_CALLS) {
      if (item.re.test(line)) {
        mode = item.mode;
        break;
      }
    }

    let selector = '';
    if (mode) {
      // 定位器调用的参数就是这一行里「第一个括号之后」的内容
      const open = line.search(/\bget_?[bB]y_?[A-Za-z_]+\s*\(/);
      const seg = open >= 0 ? line.slice(line.indexOf('(', open) + 1) : '';
      if (mode === 'role') {
        const enumRole = ariaRoleOf(seg);
        const name = accessibleName(seg);
        if (enumRole) {
          // Java：AriaRole.BUTTON + new Page.GetByRoleOptions().setName("登录")
          selector = name ? enumRole + ':' + name : enumRole;
        } else {
          // Python / Node：第一个字符串参数就是角色
          const role = firstString(seg);
          selector = role ? (name ? role + ':' + name : role) : '';
        }
      } else {
        selector = firstString(seg);
      }
    } else if (/\bpage\.locator\s*\(|\blocator\s*\(/.test(line)) {
      // 从 locator 自己的括号开始取，不能拿行内第一个 '('
      // （Java 断言写成 assertThat(page.locator("#x")).isVisible() 时第一个括号是 assertThat 的）
      const at = line.search(/\b(?:page\.)?locator\s*\(/);
      const open = at >= 0 ? line.indexOf('(', at) : -1;
      const value = firstString(open >= 0 ? line.slice(open + 1) : '');
      if (/^xpath=/.test(value)) {
        mode = 'xpath';
        selector = value.slice('xpath='.length);
      } else if (value.startsWith('//') || value.startsWith('(/')) {
        mode = 'xpath';
        selector = value;
      } else if (value) {
        mode = 'css';
        selector = value;
      } else {
        // 有 locator( 但第一个参数不是字符串字面量 —— 典型是 `locator(mySelector)` 这种变量
        skipReason = '有 locator，但定位值是变量/表达式，不是字符串字面量';
      }
    }

    if (!mode || !selector) {
      skipped += 1;
      // 说明白为什么没认：能给出具体原因，用户才知道该怎么改写
      noteIgnored(
        line,
        skipReason ||
          (mode ? '认出了定位方式，但取不到定位值（可能传的是变量）' : '没找到定位器（动作行 / 普通函数调用）')
      );
      continue;
    }

    /**
     * v0.66：把 codegen 里的过滤条件接住，别再丢。
     * 从**整行**抽（不只看参数段）—— `.filter(...)` / `.nth(1)` 都在调用的尾巴上。
     */
    selector = withRefine(selector, refineSuffixes(line));

    const key = mode + '\u0000' + selector;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);

    const hint = mode === 'role' ? selector.split(':')[1] || selector : accessibleName(line) || selector;
    rows.push({
      name: toIdentifier(hint, rows.length + 1),
      mode,
      selector,
      desc: 'codegen'
    });
  }

  return { rows, skipped, duplicates, ignored, chains };
}