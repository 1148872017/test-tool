'use strict';
/**
 * 生成产物的「可编译性」回归套件（v0.65，v0.73 加固，v0.74 把豁免撤了）
 *
 * ============================================================
 * 为什么要有这一套
 * ============================================================
 * v0.60 我给积木加了「保存到文件」，README 写着「带 import 的完整文本，落盘即可编译」。
 * 实际交出去的是：
 *     com.microsoft.playwright.Page        ← 裸全限定名，没有 import 关键字
 *     @Test                                ← 孤立方法，没有 class 包裹
 * 用户把它粘进 IDEA，compile 直接红。**这是「声称能编译但根本不能」的谎**，
 * 而此前所有套件都在比字符串有没有某段文本 —— 没人真的编译过。
 *
 * 所以这一套不比对文本，直接调用真实编译器：
 *   Java   → javac（判「产物自身错误」还是「用户项目缺 jar」）
 *   Python → python -m py_compile（纯语法，不需要依赖）
 *
 * ============================================================
 * v0.73：把「缺依赖」与「产物错了」分开（T1/T2/T4/T5）
 * ============================================================
 * 老版本把 `cannot find symbol` / `package xxx does not exist` 一律当「缺用户依赖，属正常」，
 * 实测把 `given()` 改成不存在的标识符仍然 PASS —— 门禁等于没装。现在的判据：
 *
 *   1. 语法/结构类错误（`';' expected`、`illegal start`、`unclosed string`…）→ 产品错，FAIL；
 *   2. `package a.b.c does not exist`：
 *        · a.b.c 命中外部库白名单（playwright/testng/restassured/jackson/lombok…）→ 缺依赖，属正常；
 *        · 否则：javac 也会把「没解析到的类型」报成 package（`new BrowserType.LaunchOptions()`），
 *          若源码里有对应的 import 也算缺依赖；再否则 → 产品错，FAIL；
 *   3. `cannot find symbol`：解析符号名，
 *        · 命中外部库符号且**源码里确实有对应 import** → 缺依赖，属正常
 *          （这条「必须被 import 印证」是关键：删掉一行 import 后符号就无从解释了，必须红）；
 *        · 其余一律 FAIL。判不准就 FAIL，宁可严一点；
 *        （v0.73 这里还有两条豁免 ——「用户基类提供的字段」「外部库注解」——
 *          用来放行产物自己没声明/没 import 的符号。v0.74 已**连根删掉**，见下一节。）
 *   4. 子进程本身没起来（`r.error` / `status === null`，如 EPERM/ETIMEDOUT）→ **infra 失败**，
 *      单独计数、单独文案，绝不输出「空串语法错」；
 *   5. javac/python 找到但跑不起来（`--version` 非零）→ infra 失败（红），
 *      不许当成「没装」静默跳过。
 *
 * 反例（T2）：下面有一组负样本断言，期望值都是「必须 FAIL」
 * （语法坏的、丢了 import 的、丢了字段声明的、把 given() 改成不存在的标识符的），
 * 外加两条元断言（`javacSyntax` 对已知坏样本必须返回 ok:false、对已知好样本必须 ok:true）。
 * 把 `javacSyntax()` 改成 `return { ok: true }`，这些断言会立刻变红 —— 门禁自己也被门禁盯着。
 *
 * ============================================================
 * v0.74：豁免是给产物打的补丁 —— 产物补完，补丁必须撤
 * ============================================================
 * v0.73 之后门禁不撒谎了，但两条豁免在替**产物**兜底：
 *   · `CONTEXT_ANNOTATIONS`：`@Test` 这类注解的 import「归用户工程管」；
 *   · `CONTEXT_FIELDS`：`page` / `browser` 这些字段「由用户基类提供」。
 * 于是门禁是绿的、说的也是实话（「缺依赖，属正常」），可用户拿到的文件仍然
 * `cannot find symbol: class Test` / `variable page` —— 这就是「左兜右兜」：
 * 门禁把「产物缺东西」也算进了「用户缺依赖」。
 *
 * v0.74 先把产物补全（积木产物自己 import `@Test`、自己声明 `page` 字段，
 * 见 shared/uiStepGen.js 与 shared/apiFlowGen.js），再把这两条豁免**连根删掉**。
 * 现在只剩一条判据：符号必须由源码里的 import 自己作证（importCorroborates）。
 * 它比白名单严、也比白名单诚实 —— 删掉一行 import，对应符号立刻无从解释，判红。
 *
 * 如果将来产物改成 `extends BaseTest`（字段真的来自基类），豁免要按
 * 「源码里确实有 extends」这个条件重新收窄，**而不是**无条件放行 ——
 * 无条件放行等于把「产物忘了声明」也一起放过。
 *
 * 找不到 javac / python 时**显式跳过并说明**（不静默通过）——
 * 这台机器上它们存在，但换台机器不该因此变红或变绿。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const codegen = require(path.join(ROOT, 'shared', 'codegen.js'));
const uiGen = require(path.join(ROOT, 'shared', 'uiStepGen.js'));
const apiGen = require(path.join(ROOT, 'shared', 'apiFlowGen.js'));

/*
 * 超时值说明（T10）：
 * 这套里没有一处 setTimeout 死等 —— 墙钟时间基本都花在真编译上（本机全量约 3 秒）。
 * 下面只是「编译卡住时多久放弃」，所以按真实耗时留余量，不再是 60 秒的拍脑袋值：
 *   单文件 javac 实测 ~0.4 s，冷启动 + 杀软扫描最多几秒；30 s 足够，且卡死时能早点报 infra。
 */
const PROBE_TIMEOUT_MS = 5000; // --version 探测，正常 <100ms
const COMPILE_TIMEOUT_MS = 30000; // 单文件编译

/* ---------------- 记账（PASS / FAIL / SKIP / INFRA 四态） ---------------- */

const results = [];

/** @param {'assert'|'infra'} kind */
function record(name, ok, extra, kind) {
  results.push({
    name,
    ok: !!ok,
    kind: kind || 'assert',
    // 只在失败时保留 detail：全绿时不必背着一大串 JSON
    detail: ok ? '' : String(extra === undefined || extra === null ? '' : extra)
  });
  return !!ok;
}

const check = (name, cond, extra) => record(name, cond, extra);
/** 显式跳过：仍然计为「没判」，不许当通过 */
const skip = (name, note) => results.push({ name, ok: true, skipped: true, note: note || '', kind: 'assert', detail: '' });
/** 基础设施失败：环境坏了（不是产品错），单独计数 + 单独文案 */
const infra = (name, detail) => record(name, false, String(detail || ''), 'infra');

/* ---------------- 找编译器（找到 ≠ 可用，T5） ---------------- */

/**
 * 探一下这个可执行文件能不能真跑起来。
 * @returns {{state:'ok'|'missing'|'broken', detail:string, version:string}}
 */
function probeExe(exe, args) {
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, windowsHide: true });
  const text = (String(r.stdout || '') + String(r.stderr || '')).trim();
  if (r.error || r.status === null) {
    const code = r.error ? r.error.code || r.error.message : 'status=null（大概率被超时或权限杀掉）';
    // ENOENT = 这个路径/命令根本不存在 → 算「没装」；其余（EPERM/ETIMEDOUT/EACCES）算「装了但坏了」
    const state = code === 'ENOENT' ? 'missing' : 'broken';
    return { state, detail: code + (text ? ' / ' + text.slice(0, 200) : ''), version: '' };
  }
  if (r.status !== 0) return { state: 'broken', detail: 'exit ' + r.status + (text ? ' / ' + text.slice(0, 200) : ''), version: '' };
  return { state: 'ok', detail: '', version: text.split(/\r?\n/)[0].trim() };
}

/**
 * 找 javac。
 * 显式路径**存在**但跑不起来 → broken（红），不许当成「没装」跳过（T5）。
 */
function findJavac() {
  const explicit = [
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'javac.exe') : '',
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'javac') : '',
    'D:\\Java\\jdk-17\\bin\\javac.exe'
  ].filter(Boolean);
  for (const c of explicit) {
    if (!fs.existsSync(c)) continue;
    // 文件在 ≠ 能跑（权限/损坏/32 位不匹配都会让 spawn 直接报 EPERM/EINVAL）
    const p = probeExe(c, ['-version']);
    if (p.state === 'ok') return { state: 'ok', path: c, version: p.version, detail: '' };
    return { state: 'broken', path: c, version: '', detail: c + ' 存在但跑不起来：' + p.detail };
  }
  // 再试 PATH 上的 javac（换台机器 JAVA_HOME 没设也能用）
  const onPath = probeExe('javac', ['-version']);
  if (onPath.state === 'ok') return { state: 'ok', path: 'javac', version: onPath.version, detail: '' };
  if (onPath.state === 'broken') return { state: 'broken', path: 'javac', version: '', detail: 'PATH 上的 javac 跑不起来：' + onPath.detail };
  return { state: 'missing', path: '', version: '', detail: '没找到 javac（试过 JAVA_HOME/bin、D:\\Java\\jdk-17\\bin、PATH）' };
}

/**
 * 找 python。显式路径存在但坏了 → broken（红），不再静默当成「没装」（T5）。
 */
function findPython() {
  const explicit = ['D:\\python\\python.exe'];
  for (const c of explicit) {
    if (!fs.existsSync(c)) continue;
    const p = probeExe(c, ['--version']);
    if (p.state === 'ok') return { state: 'ok', path: c, version: p.version, detail: '' };
    return { state: 'broken', path: c, version: '', detail: c + ' 存在但跑不起来：' + p.detail };
  }
  for (const name of ['python', 'python3']) {
    const p = probeExe(name, ['--version']);
    if (p.state === 'ok') return { state: 'ok', path: name, version: p.version, detail: '' };
    // PATH 上的命令失败多为「没装 / 是商店占位符」，不当成环境坏掉
  }
  return { state: 'missing', path: '', version: '', detail: '没找到 python（试过 D:\\python、PATH 的 python/python3）' };
}

const JAVAC_INFO = findJavac();
const PYTHON_INFO = findPython();
const JAVAC = JAVAC_INFO.state === 'ok' ? JAVAC_INFO.path : '';
const PYTHON = PYTHON_INFO.state === 'ok' ? PYTHON_INFO.path : '';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-gensyntax-'));

/* ============================================================
 * Java：javac 诊断分类
 * ============================================================ */

/** 去掉注释和字符串，避免注释里的 { } 干扰括号配对 */
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; continue; }
      if (c === '"') { mode = 'str'; i += 1; continue; }
      if (c === "'") { mode = 'chr'; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (mode === 'line') { if (c === '\n') { mode = 'code'; out += c; } i += 1; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i += 2; } else i += 1; continue; }
    if (mode === 'str') { if (c === '\\') { i += 2; continue; } if (c === '"') mode = 'code'; i += 1; continue; }
    if (mode === 'chr') { if (c === '\\') { i += 2; continue; } if (c === "'") mode = 'code'; i += 1; continue; }
  }
  return out;
}

/**
 * Java 产物的「文件级」结构检查 —— 这三条是这次踩坑的核心，必须独立断言，
 * 因为缺依赖时 javac 会先报 import 错误，掩盖掉「其实连 class 都没有」。
 */
function javaFileShape(src) {
  const clean = stripCommentsAndStrings(src);
  return {
    hasTypeDecl: /(^|\n)\s*(public\s+)?(abstract\s+)?(final\s+)?(class|interface|enum)\s+[\w$]/.test(clean),
    // 裸全限定名清单：首行像 a.b.C 且全文没有 import 关键字
    bareImportList:
      /(^|\n)\s*[a-z][\w$]*(\.[\w$]+)+\s*$/m.test(clean) && !/(^|\n)\s*import\s/.test(clean),
    // 裸的 static xxx（少了 import 关键字）
    rawStaticImport: /(^|\n)\s*static\s+[a-z][\w$]*\./.test(clean),
    bracesBalanced: (clean.match(/\{/g) || []).length === (clean.match(/\}/g) || []).length,
    hasPackageFirst: /^(\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/\n|\s*\n)*(\s*package\s+[\w.]+\s*;)/.test(src)
  };
}

/**
 * 外部库包白名单（小写比对）。
 * 只回答一个问题：这条 `package X does not exist` 是不是「用户项目没带 jar」造成的。
 */
const EXTERNAL_PACKAGES = [
  'com.microsoft.playwright',
  'org.testng',
  'org.junit',
  'org.hamcrest',
  'io.restassured',
  'com.fasterxml.jackson',
  'lombok',
  'org.slf4j',
  'okhttp3',
  'okio',
  'com.squareup.okhttp3',
  'com.google.gson',
  'org.assertj',
  'org.mockito',
  'org.apache.logging',
  'io.qameta.allure',
  'org.openqa.selenium',
  'org.jsoup',
  'com.alibaba.fastjson',
  /* v0.74.1：Java 配置读取器（Config.java）读 YAML 用 SnakeYAML，属正常外部依赖。
   * 漏了它这一条会被判成「产物缺 import」的 product 错误 —— 而事实是用户工程没带 jar。 */
  'org.yaml.snakeyaml'
];

/*
 * v0.74 删掉的两条豁免（写在这里当墓碑，别再请回来）：
 *
 *   CONTEXT_ANNOTATIONS = ['Test', 'BeforeClass', …, 'Data', 'Step', 'Feature', …]
 *     「这些注解的归属由用户工程决定」→ 产物里 `@Test` 却没 import 也算过关。
 *     后果：产物缺一行 `import org.testng.annotations.Test;`，门禁一路绿灯。
 *     现在产物自己带这条 import，豁免删除；注解缺 import 时符号无从解释，判红。
 *
 *   CONTEXT_FIELDS = ['page', 'browser', 'browserContext', 'context', …]
 *     「这些字段由用户基类提供」→ 产物里 `page.navigate()` 没声明也算过关。
 *     后果：产物缺 `protected Page page;`，门禁一路绿灯。
 *     现在 uiStepGen 的 fileCode 自己声明该字段，豁免删除；没声明就是产物错。
 *
 * 两条豁免的共同毛病：它们把「产物缺东西」和「用户缺 jar」判成了同一件事。
 * 唯一有资格豁免的判据是 import 印证（importCorroborates）—— 那条是产物自己的陈述。
 */

/** 语法/结构类错误：一定是产物自身的问题 */
const SYNTAX_ERROR =
  /('\S'|";"|'\)'|'\}'|'\]')\s*expected|illegal start|reached end of file|not a statement|class, interface, enum, or record expected|class, interface, or enum expected|invalid method declaration|unclosed string|unclosed character|unclosed comment|orphaned case|duplicate class|<identifier> expected/i;

/** 包名是否命中外部库白名单（含子包） */
function isExternalPackage(pkg) {
  const p = String(pkg || '').toLowerCase();
  return EXTERNAL_PACKAGES.some((w) => p === w || p.indexOf(w + '.') === 0);
}

/** 源码里的 import 行 */
function importLines(src) {
  return String(src || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*import\s/.test(l));
}

/**
 * 源码里有没有 import 能「印证」这个符号。
 * 这条是删掉一行 import 必须红的全部依据：没有 import 说话的符号，javac 的报错只能算产品错。
 */
function importCorroborates(src, sym) {
  if (!sym) return false;
  for (const line of importLines(src)) {
    const m = /^\s*import\s+(static\s+)?([\w.$]+?)(\.\*)?\s*;/.exec(line);
    if (!m) continue;
    const fq = m[2];
    const parts = fq.split('.');
    if (parts[parts.length - 1] === sym) return true; // 类名 / static import 的成员名
    if (m[3] && isExternalPackage(fq)) return true; // import a.b.*
  }
  return false;
}

/**
 * 产物里出现的每个 `@Xxx` 注解，其类型是不是都在 import 清单里（v0.74 新断言）。
 *
 * 为什么不只靠 javac：javac 只有在类型解析失败时才吭声，而「注解归属用户工程」
 * 那条豁免（v0.74 已删）正好把它的吭声吃掉了。更根本的是：这条断言不看编译器，
 * 只看产物自己说不说得通 —— 一个不继承任何基类的独立类用了某注解，就必须自己 import，
 * 没有第二种解释。扫描前先剥掉注释和字符串，避免把 `// @Test` 或选择器里的 @ 当注解。
 *
 * @returns {string[]} 缺 import 的注解类型名（空数组 = 全都有）
 */
function annotationsWithoutImport(src) {
  const clean = stripCommentsAndStrings(String(src || ''));
  const used = Array.from(new Set((clean.match(/@[A-Z][A-Za-z0-9_]*/g) || []).map((s) => s.slice(1))));
  const imported = [];
  for (const line of importLines(src)) {
    const m = /^\s*import\s+(?:static\s+)?([\w.$]+?)\s*;/.exec(line);
    if (!m) continue;
    const parts = m[1].split('.');
    imported.push(parts[parts.length - 1]);
  }
  return used.filter((n) => imported.indexOf(n) < 0);
}

/**
 * 把 javac 的 stderr 拆成一条条诊断。
 * 格式形如：
 *   C:\...\Foo.java:12: error: cannot find symbol
 *       @Test
 *        ^
 *     symbol:   class Test
 *     location: class Foo
 */
function parseDiagnostics(out) {
  const lines = String(out || '').split(/\r?\n/);
  const diags = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^.*?:\d+:\s*error:\s*(.*)$/.exec(lines[i]) || /^error:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const d = { message: m[1].trim(), raw: lines[i].trim(), symbolKind: '', symbol: '', location: '' };
    /*
     * javac 的排版是「error: 行 → 出错的源码行 → ^ → symbol: / location:」，
     * 所以不能遇到第一行不认识的就 break（源码行谁都不匹配），
     * 一路扫到「下一条诊断」或 6 行封顶为止。
     */
    for (let j = i + 1; j < lines.length && j <= i + 6; j++) {
      if (/^.*?:\d+:\s*(error|warning):/.test(lines[j])) break;
      const ls = /^\s*symbol:\s*(\w+\s+)?(.+)$/.exec(lines[j]);
      if (ls) {
        if (!d.symbol) {
          d.symbolKind = String(ls[1] || '').trim();
          d.symbol = String(ls[2] || '').trim();
        }
        continue;
      }
      const ll = /^\s*location:\s*(.+)$/.exec(lines[j]);
      if (ll) {
        if (!d.location) d.location = String(ll[1] || '').trim();
        continue;
      }
    }
    diags.push(d);
  }
  return diags;
}

/** 从 `method given()` / `class Page` / `variable page` 里取出符号名 */
function symbolName(d) {
  const raw = String(d.symbol || '');
  const first = raw.split(/[\s.(]/).filter(Boolean)[0];
  return first || '';
}

/**
 * 单条诊断归类：'product' = 产物自己错了；'dep' = 用户项目缺 jar 的正常结果。
 */
/**
 * 同包兄弟类（v0.74.4）。
 *
 * 生成目标里有几个是**同包协作**的：`com.test.base` 下有
 * Config / BaseTest / LoginHelper / DbHelper —— 它们互相引用时**不需要 import**（同包）。
 * 而这道门禁是**单文件编译**，javac 看不到同包的另一个文件，于是报
 * `cannot find symbol: Config`。
 *
 * 这类符号不是「产物缺 import」，而是「编译单元不全」——
 * 真实工程里这些文件是一起放进 `com.test.base` 的。
 *
 * 边界（故意收得很紧，别扩大）：
 *   1. 只认这张白名单里的类名，而且它们**全部由本项目生成器产出**；
 *   2. 还要求源码里**确实没有** import 它 —— 同包才不需要 import，
 *      真写了 import 反而说明包名算错了，那种情况走原判定报红。
 */
const SIBLING_CLASSES = ['Config', 'BaseTest', 'LoginHelper', 'DbHelper'];

/** 源码里有没有针对某个简单类名的 import（用来区分「同包」和「漏 import」） */
function hasImportFor(src, sym) {
  if (!sym) return false;
  for (const line of importLines(src)) {
    const m = /^\s*import\s+(static\s+)?([\w.$]+?)(\.\*)?\s*;/.exec(line);
    if (!m) continue;
    const parts = m[2].split('.');
    if (parts[parts.length - 1] === sym) return true;
  }
  return false;
}

function classifyDiagnostic(d, src) {
  const msg = d.message;

  // 1. 语法 / 结构：一定是产物的问题
  if (SYNTAX_ERROR.test(msg)) return { kind: 'product', why: '语法/结构错' };

  // 2. package a.b.c does not exist
  const pkgM = /^package\s+([\w.$]+)\s+does not exist$/.exec(msg);
  if (pkgM) {
    const pkg = pkgM[1];
    if (isExternalPackage(pkg)) return { kind: 'dep', why: '缺外部包 ' + pkg };
    // javac 也会把「没解析到的类型」报成 package（new BrowserType.LaunchOptions()）
    const tail = pkg.split('.').pop();
    if (importCorroborates(src, tail)) return { kind: 'dep', why: '缺外部类型 ' + pkg + '（源码里有对应 import）' };
    return { kind: 'product', why: '包/类型 ' + pkg + ' 不存在，且源码里没有对应 import' };
  }

  // 3. cannot find symbol
  if (/^cannot find symbol$/.test(msg)) {
    const name = symbolName(d);
    if (!name) return { kind: 'product', why: '符号缺失但 javac 没给符号名' };
    // v0.74：这里以前有两条豁免（用户基类字段 / 外部库注解），已删除。
    //   现在符号要么被 import 印证（缺 jar），要么就是产物没声明 —— 没有第三条路。
    if (importCorroborates(src, name)) return { kind: 'dep', why: '符号 ' + name + '（源码里有对应 import）' };
    /*
     * v0.74.4 唯一的第三条路：同包兄弟类。
     * 只对白名单里的类名生效，且仅当源码**没有** import 它（那正是同包的特征）。
     */
    if (SIBLING_CLASSES.indexOf(name) >= 0 && !hasImportFor(src, name)) {
      return { kind: 'dep', why: '同包兄弟类 ' + name + '（单文件编译看不到，真实工程里在同一个包里）' };
    }
    return { kind: 'product', why: '符号 ' + name + ' 在源码里没有任何 import / 声明支撑' };
  }

  // 4. static import 的连带错误：只有在同一次 javac 里已有「缺外部包」时才放过
  if (/^static import only from classes and interfaces$/.test(msg)) {
    return { kind: 'dep-followup', why: '静态 import 的类没解析到' };
  }

  // 5. cannot access xxx
  if (/^cannot access\s+/.test(msg)) {
    const name = symbolName(d) || String(msg).replace(/^cannot access\s+/, '').split(/[\s(]/)[0];
    if (isExternalPackage(name) || importCorroborates(src, name.split('.').pop())) {
      return { kind: 'dep', why: '访问不到 ' + name + '（依赖没在 classpath）' };
    }
    return { kind: 'product', why: '访问不到 ' + name };
  }

  // 6. 其余一律按产物错处理（判不准就 FAIL）
  return { kind: 'product', why: '未识别的 javac 报错' };
}

/**
 * 真编译一次。
 *
 * @returns {{ok:boolean, out?:string, depMissing?:boolean, infra?:boolean, skipped?:boolean, detail?:string, notes?:string[], reasons?:string[]}}
 */
function javacSyntax(src) {
  if (!JAVAC) return { skipped: true };
  const dir = fs.mkdtempSync(path.join(tmp, 'j-'));
  // javac 要求 public class 的文件名 = 类名
  const clsM = /(?:^|\n)\s*public\s+(?:abstract\s+|final\s+)?(?:class|interface|enum)\s+([\w$]+)/.exec(src);
  const name = (clsM ? clsM[1] : 'Snippet') + '.java';
  const file = path.join(dir, name);
  fs.writeFileSync(file, src, 'utf8');
  // JDK 8 的 javac 不会自动创建 -d 目录，缺了就 exit 2「找不到目录」，
  // 结果是这道门禁从没真跑过编译（假红/假绿）。自己先建好。
  const outDir = path.join(dir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const r = spawnSync(
    JAVAC,
    ['-J-Duser.language=en', '-J-Duser.country=US', '-encoding', 'UTF-8', '-proc:none', '-d', outDir, file],
    { encoding: 'utf8', timeout: COMPILE_TIMEOUT_MS, windowsHide: true }
  );

  // T4：子进程根本没跑起来时，输出是空串 —— 那说明环境坏了，不是语法错。
  // 先判这一支，否则「空串语法错」会让下一个排查的人以为是产物的问题。
  if (r.error || r.status === null) {
    const code = r.error ? r.error.code || r.error.message : 'status=null（超时或被杀）';
    return { infra: true, detail: 'javac 子进程没起来：' + code + '（timeout=' + COMPILE_TIMEOUT_MS + 'ms）' };
  }

  const out = String(r.stderr || '') + String(r.stdout || '');
  if (r.status === 0) return { ok: true };

  const diags = parseDiagnostics(out);
  if (!diags.length) {
    // 有非零退出码却解析不出任何诊断：同样归 infra（工具链问题），别假装是语法错
    return { infra: true, detail: 'javac exit=' + r.status + ' 但输出里没有任何 error 诊断：' + out.slice(0, 300) };
  }

  const classified = diags.map((d) => ({ d, c: classifyDiagnostic(d, src) }));
  const hasDep = classified.some((x) => x.c.kind === 'dep');
  const misses = [];
  for (const x of classified) {
    if (x.c.kind === 'dep') continue;
    if (x.c.kind === 'dep-followup') {
      // 没有「缺外部包」垫底时，静态 import 报错就是产物自己的问题
      if (hasDep) continue;
      misses.push(x.d.raw + ' → 静态 import 的类没解析到，但整份输出里没有「缺外部包」');
      continue;
    }
    misses.push(x.d.raw + ' → ' + x.c.why);
  }

  if (misses.length) {
    return {
      ok: false,
      out: out.slice(0, 1500),
      reasons: misses,
      depMissing: hasDep
    };
  }
  const notes = classified.filter((x) => x.c.kind === 'dep').map((x) => x.c.why);
  return { ok: true, depMissing: true, notes: Array.from(new Set(notes)) };
}

function pySyntax(src) {
  if (!PYTHON) return { skipped: true };
  const dir = fs.mkdtempSync(path.join(tmp, 'p-'));
  const file = path.join(dir, 'x.py');
  fs.writeFileSync(file, src, 'utf8');
  const r = spawnSync(PYTHON, ['-m', 'py_compile', file], { encoding: 'utf8', timeout: COMPILE_TIMEOUT_MS, windowsHide: true });
  if (r.error || r.status === null) {
    const code = r.error ? r.error.code || r.error.message : 'status=null（超时或被杀）';
    return { infra: true, detail: 'python 子进程没起来：' + code };
  }
  if (r.status === 0) return { ok: true };
  const out = String(r.stderr || '') + String(r.stdout || '');
  if (!out.trim()) return { infra: true, detail: 'py_compile exit=' + r.status + ' 但没有任何输出' };
  return { ok: false, out: out.slice(0, 1500) };
}

/* ---------------- 断言包装（把 javac 的四种结果写成人话） ---------------- */

/** 检查一个「完整文件」产物 */
function checkJavaFile(label, src) {
  if (!String(src || '').trim()) return check(label + '：产物非空', false, '空产物');
  const shape = javaFileShape(src);
  check(label + '：有 class/interface 声明', shape.hasTypeDecl, src.slice(0, 200));
  check(label + '：import 带关键字（不是裸全限定名清单）', !shape.bareImportList && !shape.rawStaticImport, src.slice(0, 200));
  check(label + '：括号配对', shape.bracesBalanced, 'braces');
  const r = javacSyntax(src);
  if (r.skipped) {
    skip(label + '：javac 语法编译', '本机没有 javac');
    return;
  }
  if (r.infra) {
    infra(label + '：javac 语法编译（infra：编译器跑不起来）', r.detail);
    return;
  }
  check(
    label + '：javac 语法通过' + (r.depMissing ? '（缺用户项目依赖，属正常）' : ''),
    r.ok,
    // 失败时把「原始 javac stderr + 分类理由」一起打出来：只知道红了不知道为什么红 = 白红
    r.ok ? '' : 'javac 原文：' + String(r.out || '').replace(/\s+/g, ' ').slice(0, 700) + ' || 判定：' + (r.reasons || []).join(' ; ')
  );
}

function checkPython(label, src) {
  const r = pySyntax(src);
  if (r.skipped) {
    skip(label + '：py_compile', '本机没有 python');
    return;
  }
  if (r.infra) {
    infra(label + '：py_compile（infra：解释器跑不起来）', r.detail);
    return;
  }
  check(label + '：py_compile 通过', r.ok, r.out || '');
}

/* ============================================================
 * 0. 编译器自检（T5）：装了但坏了必须红
 * ============================================================ */

console.log('javac: ' + (JAVAC_INFO.state === 'ok' ? JAVAC_INFO.path + ' (' + JAVAC_INFO.version + ')' : JAVAC_INFO.state + ' — ' + JAVAC_INFO.detail));
console.log('python: ' + (PYTHON_INFO.state === 'ok' ? PYTHON_INFO.path + ' (' + PYTHON_INFO.version + ')' : PYTHON_INFO.state + ' — ' + PYTHON_INFO.detail));

if (JAVAC_INFO.state === 'broken') infra('javac 可用（找到了但跑不起来 → 环境问题，不是产物问题）', JAVAC_INFO.detail);
else if (JAVAC_INFO.state === 'missing') skip('javac 可用', '本机没有 javac');
else check('javac 可用（' + JAVAC_INFO.version + '）', true);

if (PYTHON_INFO.state === 'broken') infra('python 可用（找到了但跑不起来 → 环境问题，不是产物问题）', PYTHON_INFO.detail);
else if (PYTHON_INFO.state === 'missing') skip('python 可用', '本机没有 python');
else check('python 可用（' + PYTHON_INFO.version + '）', true);

/* ---------------- 样本数据 ---------------- */

const API_SAMPLE = {
  name: '创建订单',
  method: 'POST',
  url: '/api/order',
  module: '订单',
  bodyType: 'json',
  body: JSON.stringify({ sku: 'A1', qty: 2 }),
  paramTable: JSON.stringify([{ name: 'traceId', in: 'header', type: 'string', example: 'abc' }])
};
const PAGE_SAMPLE = {
  name: '登录页',
  url: '/login',
  elements: [
    { name: 'usernameInput', mode: 'css', selector: '#username', desc: '用户名' },
    { name: 'submitBtn', mode: 'css', selector: 'button[type=submit]', desc: '提交' }
  ]
};
const JSON_SAMPLE = JSON.stringify({ code: 0, data: { id: 1, name: 'x' } });

/* ============================================================
 * 一、7 个 codegen 目标
 * ============================================================ */

for (const t of codegen.listTargets()) {
  let input = {};
  if (t.kind === 'api') input = { api: API_SAMPLE };
  else if (t.kind === 'page') input = { page: PAGE_SAMPLE };
  else if (t.kind === 'model') input = { json: JSON_SAMPLE };
  else if (t.kind === 'base') input = {};

  const r = codegen.generate(t.key, input);
  check('codegen/' + t.key + '：能生成', r.ok, r.message);
  if (!r.ok) continue;

  if (t.lang === 'java') checkJavaFile('codegen/' + t.key, r.code);
  else checkPython('codegen/' + t.key, r.code);
}

/* ============================================================
 * 一之补：元素名治理（P1）—— 中文名 / 重名 / 关键字的产物必须**真能编译**
 * ============================================================
 * 修复前这四个元素会生成：
 *   Java   `public Locator 框()`、两个 `public Locator login()`（javac 直接报
 *          「method login() is already defined in class」）
 *   Python 两个 `def login`（后者覆盖前者，py_compile 过但第一个元素静默消失）
 * 所以这里不只看字符串，直接丢给 javac / py_compile 判。
 * 改完之后：el1 / login / login2 / class_ 四个不同方法，并且能过编译器。
 */
{
  const NAMES = [
    { name: '用户名输入框', mode: 'css', selector: '#u' },
    { name: 'Login', mode: 'css', selector: '#a' },
    { name: 'login', mode: 'css', selector: '#b' },
    { name: 'class', mode: 'css', selector: '#c' }
  ];
  const page = { name: '登录页', url: '/login', elements: NAMES };

  const java = codegen.generate('playwright-java', { page });
  check('元素名治理：Java 能生成', java.ok, java.message);
  if (java.ok) {
    const names = (String(java.code).match(/public Locator (\w+)\(\)/g) || []).map((s) => s.slice('public Locator '.length, -2));
    check('元素名治理：Java 四个元素四个不同方法（重名不再覆盖）', names.length === 4 && new Set(names).size === 4, names);
    checkJavaFile('元素名治理', java.code);
  }

  const py = codegen.generate('playwright-python', { page });
  check('元素名治理：Python 能生成', py.ok, py.message);
  if (py.ok) {
    const names = (String(py.code).match(/def (\w+)\(self\) -> Locator/g) || []).map((s) => s.slice(4, -17));
    check('元素名治理：Python 四个元素四个不同方法（后者不再覆盖前者）', names.length === 4 && new Set(names).size === 4, names);
    checkPython('元素名治理', py.code);
  }
}

/* 多接口路径 */
{
  const r = codegen.generate('java-restassured', {
    apis: [API_SAMPLE, { name: '查订单', method: 'GET', url: '/api/order/1', module: '订单' }]
  });
  check('codegen/java-restassured(多接口)：能生成', r.ok, r.message);
  if (r.ok) checkJavaFile('codegen/java-restassured(多接口)', r.code);
}

/* ============================================================
 * 二、UI 积木（code 片段 + fileCode 完整文件）
 * ============================================================ */

const UI_STEPS = [
  { actionId: 'goto', params: { url: 'https://how2j.cn/frontroute' } },
  { actionId: 'click', params: { el: 'start_1' }, elementMode: 'role', elementSelector: 'button:点击选择学习路线' },
  { actionId: 'fill', params: { el: 'usernameInput', text: 'admin' }, elementMode: 'css', elementSelector: '#username' },
  { actionId: 'assert-visible', params: { el: 'start_1' }, elementMode: 'role', elementSelector: 'button:点击选择学习路线' },
  { actionId: 'wait-timeout', params: { ms: 3000 } },
  { actionId: 'refresh-interval', params: { count: 2, ms: 500 } }
];
const UI_ELEMENTS = [
  { name: 'start_1', mode: 'role', selector: 'button:点击选择学习路线' },
  { name: 'usernameInput', mode: 'css', selector: '#username' }
];

for (const lang of ['java', 'python']) {
  const r = uiGen.generateSteps({
    steps: UI_STEPS,
    lang,
    pomMode: 'none',
    pageName: 'how2j',
    elements: UI_ELEMENTS,
    packageName: lang === 'java' ? 'com.test.test' : ''
  });

  check('ui-brick/' + lang + '：有 fileCode（复制/保存要交完整文件）', typeof r.fileCode === 'string' && r.fileCode.length > 0, 'no fileCode');
  check('ui-brick/' + lang + '：fileCode 带类名 ' + r.testClassName, r.fileCode.indexOf(r.testClassName) >= 0, r.testClassName);

  if (lang === 'java') {
    checkJavaFile('ui-brick/java', r.fileCode);
    check('ui-brick/java：写了 package（传了包名时）', /^package com\.test\.test;/.test(r.fileCode), r.fileCode.slice(0, 80));
    check('ui-brick/java：类名是 *Test 结尾（TestNG 惯例）', /Test$/.test(r.testClassName), r.testClassName);
    /*
     * v0.74：注解必须自带 import（去掉 CONTEXT_ANNOTATIONS 豁免后，这条就是那条豁免的替代品，
     * 而且比豁免严格 —— 豁免是「不判」，这里是「必须判对」）。
     */
    const noImport = annotationsWithoutImport(r.fileCode);
    check(
      'ui-brick/java：@Xxx 注解的类型都在 import 清单里',
      noImport.length === 0,
      '这些注解没有 import：' + noImport.join('、') + '（产物第一行注释：' + JSON.stringify(r.fileCode.split('\n').slice(0, 3)) + '）'
    );
    /*
     * v0.74：page 必须有声明。这条和 javac 检查是**两遍**：javac 报的是
     * `cannot find symbol: variable page`（信息散在一堆缺 jar 的报错里），
     * 这条直接把「积木产物忘了声明字段」点名，坏了不用去猜。
     */
    check(
      'ui-brick/java：声明了 page 字段（否则 page.navigate 编不过）',
      /^\s*protected\s+Page\s+page\s*;/m.test(r.fileCode),
      r.fileCode.split('\n').slice(0, 14).join(' / ')
    );
  } else {
    checkPython('ui-brick/python', r.fileCode);
    // pytest 默认只收集 Test* 开头的类 —— 叫 How2jTest 的话一个用例都不会跑
    check('ui-brick/python：类名以 Test 开头（否则 pytest 不收集）', /^Test[A-Za-z]/.test(r.testClassName), r.testClassName);
    check('ui-brick/python：不写 package（Python 没这个概念）', !/^package /m.test(r.fileCode), 'has package');
  }
}

/* ============================================================
 * 三、接口积木
 * ============================================================ */

/*
 * 注意 `as`（响应存为变量）必须填：
 * 它是后续步骤引用响应时的变量名；不填的话生成器会退化成 resp1 并给警告，
 * 而后面 extract-json 还按 `loginResp` 引用 —— 生成出来的代码本身就是编译不过的。
 * 老版本因为门禁把 cannot find symbol 全吞了，这个样本错误一直没被发现（v0.73 修）。
 */
const API_STEPS = [
  { actionId: 'call', params: { as: 'loginResp', method: 'POST', path: '/api/login' } },
  { actionId: 'extract-json', params: { from: 'loginResp', path: '$.data.token', as: 'token' } },
  { actionId: 'assert-status', params: { from: 'loginResp', code: 200 } }
];

for (const lang of ['java', 'python']) {
  const r = apiGen.generateApiFlow({
    steps: API_STEPS,
    lang,
    baseUrl: 'https://api.test',
    testName: 'testOrderFlow',
    packageName: lang === 'java' ? 'com.test.api' : ''
  });

  check('api-brick/' + lang + '：有 fileCode', typeof r.fileCode === 'string' && r.fileCode.length > 0, 'no fileCode');

  if (lang === 'java') {
    checkJavaFile('api-brick/java', r.fileCode);
    check('api-brick/java：class 名由方法名推出（OrderFlowTest）', r.testClassName === 'OrderFlowTest', r.testClassName);
    // v0.74：同 ui-brick —— 注解必须自带 import（这条替代删掉的 CONTEXT_ANNOTATIONS 豁免）
    const noImport = annotationsWithoutImport(r.fileCode);
    check(
      'api-brick/java：@Xxx 注解的类型都在 import 清单里',
      noImport.length === 0,
      '这些注解没有 import：' + noImport.join('、') + '（产物前 3 行：' + JSON.stringify(r.fileCode.split('\n').slice(0, 3)) + '）'
    );
  } else {
    checkPython('api-brick/python', r.fileCode);
    // Python 接口积木是模块级函数（无 self），包 class 会变成错方法
    check('api-brick/python：不包 class（模块级函数，无 self）', !/^class /m.test(r.fileCode), r.fileCode.slice(0, 120));
  }
}

/* ============================================================
 * 四、产物格式细节（这几条最容易被「改一处忘一处」弄坏）
 * ============================================================ */

{
  const one = uiGen.generateSteps({
    steps: [{ actionId: 'goto', params: { url: 'https://x.cn' } }],
    lang: 'java',
    pomMode: 'none',
    pageName: 'demo',
    packageName: 'com.a.b'
  });
  const lines = one.fileCode.split('\n');
  check('格式：package 在第一行', lines[0] === 'package com.a.b;', lines[0]);
  check('格式：package 后有空行', lines[1] === '', JSON.stringify(lines.slice(0, 3)));
  // import 块的位置随「有没有 package / 有几条 import」变化，所以动态找最后一条 import
  const lastImport = lines.reduce((acc, l, i) => (l.indexOf('import ') === 0 ? i : acc), -1);
  check('格式：import 存在', lastImport > 0, JSON.stringify(lines.slice(0, 6)));
  check('格式：import 之后、class 之前有空行', lines[lastImport + 1] === '', JSON.stringify(lines.slice(0, 6)));
  check(
    '格式：class 紧跟空行之后',
    lines[lastImport + 2].indexOf('public class ') === 0,
    JSON.stringify(lines.slice(0, 6))
  );
  check('格式：方法体缩进 4 空格', /\n {4}@Test/.test(one.fileCode), one.fileCode.slice(0, 200));
  check('格式：类闭合', /\n}\n$/.test(one.fileCode), JSON.stringify(one.fileCode.slice(-20)));
}

/* ============================================================
 * 五、门禁自己的反例（T2）—— 每条断言都期望 javacSyntax 判红
 * ============================================================ */

/**
 * 3 条手写坏样本 + 3 条「拿真产物改坏」的样本（下面三个 build*）。
 * 期望值统一是「必须 FAIL」：谁把 javacSyntax 改回恒真，这些立刻变红
 * （这正是它们存在的意义）。
 */
const NEGATIVE_SAMPLES = [
  {
    name: '漏分号',
    src: 'package com.a.b;\n\npublic class MissingSemicolon {\n    int x = 1\n}\n',
    why: '少了分号'
  },
  {
    name: '裸全限定名清单（无 import 关键字）',
    src: 'com.microsoft.playwright.Page\ncom.microsoft.playwright.Browser\n',
    why: '只有 FQN、没有 import/class'
  },
  {
    name: '少一个引号',
    src: 'package com.a.b;\n\npublic class UnclosedString {\n    String s = "oops;\n}\n',
    why: '字符串没闭合'
  }
];

/** 「删掉一行 import」的负样本要基于**真产物**造：这样才能证明「缺依赖」和「丢 import」被区分开了 */
function buildMissingImportSample() {
  const gen = codegen.generate('playwright-java', { page: PAGE_SAMPLE });
  if (!gen.ok) return { error: 'playwright-java 生成失败：' + gen.message };
  const before = gen.code;
  const after = before.replace(/^import com\.microsoft\.playwright\.Page;\s*$/m, '');
  if (after === before) return { error: '样本没造出来：产物里没有 `import com.microsoft.playwright.Page;`' };
  return { src: after, why: '删掉了 import com.microsoft.playwright.Page;' };
}

/**
 * 报告 T1 的原始复现：把 `given()` 改成不存在的标识符。
 * 老门禁对任何 `cannot find symbol` 都回「缺依赖，属正常」，于是这条改动一路绿灯。
 */
function buildUnknownSymbolSample() {
  const gen = apiGen.generateApiFlow({
    steps: API_STEPS,
    lang: 'java',
    baseUrl: 'https://api.test',
    testName: 'testOrderFlow',
    packageName: 'com.test.api'
  });
  const before = String(gen.fileCode || '');
  if (!before) return { error: 'api-brick/java 没生成出 fileCode，负样本无从构造' };
  const after = before.replace(/\bgiven\(\)/g, 'givne()');
  if (after === before) return { error: '样本没造出来：产物里没有 `given()`' };
  return { src: after, why: '把 given() 改成不存在的 givne()' };
}

/**
 * v0.74：删掉 `import org.testng.annotations.Test;` —— 必须红。
 *
 * 这条是「CONTEXT_ANNOTATIONS 豁免已删除」的反向证据：
 * 豁免在的时候，`cannot find symbol: class Test` 会被判成「注解归用户工程管」直接放过；
 * 豁免删了之后，符号 Test 没有任何 import 作证 → 产物错。
 * 样本从**真产物**（ui-brick/java）里抠，保证测的是用户真会拿到的那份文件。
 */
function buildMissingAnnotationImportSample() {
  const gen = uiGen.generateSteps({
    steps: [{ actionId: 'goto', params: { url: 'https://how2j.cn/frontroute' } }],
    lang: 'java',
    pomMode: 'none',
    pageName: 'how2j',
    packageName: 'com.test.test'
  });
  const before = String(gen.fileCode || '');
  if (!before) return { error: 'ui-brick/java 没生成出 fileCode，负样本无从构造' };
  const after = before.replace(/^import org\.testng\.annotations\.Test;\s*$/m, '');
  if (after === before) return { error: '样本没造出来：产物里没有 `import org.testng.annotations.Test;`' };
  return { src: after, why: '删掉了 import org.testng.annotations.Test;' };
}

/**
 * v0.74：删掉 `protected Page page;` —— 必须红。
 *
 * 这条是「CONTEXT_FIELDS 豁免已删除」的反向证据：
 * 豁免在的时候，`cannot find symbol: variable page` 会被判成「page 由用户基类提供」；
 * 豁免删了之后，page 在类里没有任何声明 → 产物错。
 */
function buildMissingFieldSample() {
  const gen = uiGen.generateSteps({
    steps: [{ actionId: 'goto', params: { url: 'https://how2j.cn/frontroute' } }],
    lang: 'java',
    pomMode: 'none',
    pageName: 'how2j',
    packageName: 'com.test.test'
  });
  const before = String(gen.fileCode || '');
  if (!before) return { error: 'ui-brick/java 没生成出 fileCode，负样本无从构造' };
  const after = before.replace(/^\s*protected Page page;\s*$/m, '');
  if (after === before) return { error: '样本没造出来：产物里没有 `protected Page page;`' };
  return { src: after, why: '删掉了 page 字段声明' };
}

if (!JAVAC) {
  skip('负样本：必须判红的坏样本', '本机没有 javac，无法验证门禁的判红能力');
} else if (JAVAC_INFO.state === 'broken') {
  skip('负样本：必须判红的坏样本', 'javac 跑不起来（已单独记 infra 失败）');
} else {
  for (const s of NEGATIVE_SAMPLES) {
    const r = javacSyntax(s.src);
    check(
      '负样本/' + s.name + '：javac 必须判红（' + s.why + '）',
      r.ok === false && !r.infra && !r.skipped,
      r.infra ? 'infra：' + r.detail : r.skipped ? 'javac 没跑' : '门禁把它判成通过了！原文：' + String(r.out || '').slice(0, 300)
    );
  }
  const miss = buildMissingImportSample();
  if (miss.error) {
    check('负样本/删掉一行 import：javac 必须判红', false, miss.error);
  } else {
    const r = javacSyntax(miss.src);
    check(
      '负样本/删掉一行 import：javac 必须判红（' + miss.why + '）',
      r.ok === false && !r.infra && !r.skipped,
      r.infra ? 'infra：' + r.detail : '门禁把「丢了 import」当成缺依赖了 —— 白名单判据失效'
    );
  }

  /* 报告 T1 的原始场景：given() → 不存在的标识符，必须红 */
  const unknown = buildUnknownSymbolSample();
  if (unknown.error) {
    check('负样本/把 given() 改成不存在的标识符：javac 必须判红', false, unknown.error);
  } else {
    const r = javacSyntax(unknown.src);
    check(
      '负样本/把 given() 改成不存在的标识符：javac 必须判红（' + unknown.why + '）',
      r.ok === false && !r.infra && !r.skipped,
      r.infra ? 'infra：' + r.detail : '门禁把未知符号当成「缺依赖」放过了 —— 这正是 T1 的假绿'
    );
  }

  /*
   * v0.74：删掉 `@Test` 的 import —— 必须红。
   * 这就是把 CONTEXT_ANNOTATIONS 删掉之后，门禁必须守住的界线：
   * 注解没有 import，符号 Test 无从解释，不能算「缺用户依赖」。
   */
  const noAnno = buildMissingAnnotationImportSample();
  if (noAnno.error) {
    check('负样本/删掉 @Test 的 import：javac 必须判红', false, noAnno.error);
  } else {
    const r = javacSyntax(noAnno.src);
    check(
      '负样本/删掉 @Test 的 import：javac 必须判红（' + noAnno.why + '）',
      r.ok === false && !r.infra && !r.skipped,
      r.infra
        ? 'infra：' + r.detail
        : '门禁把「注解没 import」当成「注解归用户工程管」放过了 —— CONTEXT_ANNOTATIONS 是不是又回来了？'
    );
  }

  /*
   * v0.74：删掉 `protected Page page;` —— 必须红。
   * 同理，这是 CONTEXT_FIELDS 被删之后必须守住的界线：page 没声明就是产物错，
   * 不许再用「由用户基类提供」糊过去。
   */
  const noField = buildMissingFieldSample();
  if (noField.error) {
    check('负样本/删掉 page 字段声明：javac 必须判红', false, noField.error);
  } else {
    const r = javacSyntax(noField.src);
    check(
      '负样本/删掉 page 字段声明：javac 必须判红（' + noField.why + '）',
      r.ok === false && !r.infra && !r.skipped,
      r.infra
        ? 'infra：' + r.detail
        : '门禁把「字段没声明」当成「由用户基类提供」放过了 —— CONTEXT_FIELDS 是不是又回来了？'
    );
  }

  /* 元断言：门禁对已知坏样本必须返回 ok:false（有人再把它改成恒真，这条立刻红） */
  const meta = javacSyntax('package com.a.b;\n\npublic class MetaCheck {\n    void m() { int x = ; }\n}\n');
  check(
    '元断言：javacSyntax 对已知坏样本必须返回 ok:false（防止门禁被改成恒真）',
    meta.ok === false && !meta.infra,
    'javacSyntax 对一段必坏代码返回了 ok=' + JSON.stringify(meta.ok) + (meta.infra ? '（infra：' + meta.detail + '）' : '')
  );

  /* 反向元断言：对已知好样本必须返回 ok:true（防止把门禁改成恒假，那同样是坏门禁） */
  const good = javacSyntax('package com.a.b;\n\npublic class MetaGood {\n    public int m() { return 1 + 1; }\n}\n');
  check(
    '元断言：javacSyntax 对已知好样本必须返回 ok:true（门禁不能恒假）',
    good.ok === true && !good.infra,
    'javacSyntax 对一段合法代码返回了 ok=' + JSON.stringify(good.ok)
  );
}

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (e) {
  /* ignore */
}

/* ============================================================
 * 汇总
 * ============================================================ */

console.log('');
const failed = results.filter((r) => !r.ok);
const infraFailed = results.filter((r) => !r.ok && r.kind === 'infra');
for (const r of results) {
  const mark = r.ok ? (r.skipped ? '  SKIP' : '  PASS') : r.kind === 'infra' ? '  INFRA' : '  FAIL';
  console.log(mark + '  ' + r.name + (r.detail ? '  -> ' + r.detail : ''));
}
const skipped = results.filter((r) => r.skipped).length;
console.log('');
console.log(
  results.length - failed.length + '/' + results.length +
    ' passed' + (skipped ? '（其中 ' + skipped + ' 项因本机缺 javac/python 跳过）' : '') +
    (failed.length ? '，' + failed.length + ' 项失败' : '')
);
if (infraFailed.length) {
  // 单独一行说清「红的是环境不是产物」，否则下一个人会去翻产物
  console.log('其中 ' + infraFailed.length + ' 项是 infra 失败（环境/工具链问题，不是产物的问题）：');
  for (const r of infraFailed) console.log('  - ' + r.name + '：' + r.detail);
}
if (JAVAC_INFO.state !== 'ok') console.log('注意：javac 不可用（' + JAVAC_INFO.state + '），Java 产物的语法编译检查被跳过（结构检查仍然执行）');
if (PYTHON_INFO.state !== 'ok') console.log('注意：python 不可用（' + PYTHON_INFO.state + '），Python 产物的 py_compile 检查被跳过');
process.exit(failed.length ? 1 : 0);
