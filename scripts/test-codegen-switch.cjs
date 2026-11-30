'use strict';
/**
 * 「生成的代码是否读配置」这条链路的守卫测试（v0.74.3）。
 *
 * ============================================================
 * 为什么单独一个套件
 * ============================================================
 * 这条链路横跨三层，任何一层漏了都不会被别处的测试发现：
 *
 *   界面开关（CodegenPage 的 useState）
 *        ↓ payload.useConfig / payload.configFile
 *   IPC 转发（ipc-codegen 的 input 构造）   ← 最容易漏的一层
 *        ↓ input.useConfig
 *   生成器（shared/codegen.js 的双分支）
 *
 * 最典型的故障：界面显示「开」、生成器按「关」出代码。用户永远对不上，
 * 而直接调 `generate()` 的单元测试全绿 —— 因为它们绕过 IPC。
 *
 * 所以这个套件**真的把 IPC handler 注册起来跑一遍**，而不是只测纯函数。
 *
 * 纯 unit 档：stub 掉 electron，只读仓库文件 + 内存运算。
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const results = [];
const check = (name, cond, extra) =>
  results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra === undefined ? null : extra) });

const ROOT = path.join(__dirname, '..');

/* ---------- 把 electron 换成 stub（ipc-codegen 需要它） ---------- */
const stubPath = path.join(__dirname, '_stub-electron.cjs');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return stubPath;
  return origResolve.call(this, request, ...args);
};

const ipcCodegen = require(path.join(ROOT, 'electron', 'ipc', 'ipc-codegen.js'));
const cg = require(path.join(ROOT, 'shared', 'codegen.js'));

/* ---------- 注册 handler，拿到真实通道 ---------- */
const handlers = {};
ipcCodegen.register({
  handle: (channel, fn) => {
    handlers[channel] = fn;
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 1 })
  },
  store: { get: () => null, list: () => [], listPage: () => ({ items: [], total: 0, truncated: false }) },
  fs,
  path,
  getWindow: () => null,
  assertUnlocked: () => {},
  assertPathIn: () => null,
  rememberPicked: () => {}
});

const API_DATA = {
  name: '创建订单',
  method: 'POST',
  url: '/order',
  module: '订单',
  paramTable: '[]',
  body: '{}',
  bodyType: 'json'
};

/** 只检查代码行：注释里讲旧写法是说明文字，不算违规 */
const codeOnly = (text) =>
  String(text || '')
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|#)/.test(l))
    .join('\n');

(async () => {
  /* ============================================================
   * 1. 生成器层：双分支
   * ============================================================ */
  const apiInput = { api: API_DATA };

  const off = cg.generate('java-restassured', apiInput);
  check('Java 默认（不传 useConfig）生成成功', off.ok === true, off);
  check(
    'Java 默认 = 硬编码 System.getProperty（与配置解耦）',
    off.ok && codeOnly(off.code).indexOf('System.getProperty("baseUrl"') >= 0,
    ''
  );
  check('Java 默认：产物里不出现 Config', off.ok && codeOnly(off.code).indexOf('Config') < 0, '');

  const on = cg.generate('java-restassured', { ...apiInput, useConfig: true });
  check('Java useConfig=true 生成成功', on.ok === true, on);
  check('Java useConfig=true：调 Config.load()', on.ok && on.code.indexOf('Config.load()') >= 0, '');
  check('Java useConfig=true：读 env.baseUrl', on.ok && on.code.indexOf('Config.get("env.baseUrl"') >= 0, '');

  const pyOff = cg.generate('python-pytest', apiInput);
  check('Python 默认：硬编码 BASE_URL', pyOff.ok && codeOnly(pyOff.code).indexOf('BASE_URL = "http://localhost') >= 0, '');
  check('Python 默认：不 import config_loader', pyOff.ok && pyOff.code.indexOf('from config_loader') < 0, '');

  const pyOn = cg.generate('python-pytest', { ...apiInput, useConfig: true });
  check('Python useConfig=true：import config_loader', pyOn.ok && /from config_loader import/.test(pyOn.code), '');
  check('Python useConfig=true：读 env.baseUrl', pyOn.ok && pyOn.code.indexOf('cfg_get("env.baseUrl"') >= 0, '');

  /* ============================================================
   * 2. Config 的 import（真 bug：测试类和 Config 不在同一个包）
   * ============================================================ */
  const importLine = (on.ok ? on.code.split('\n').find((l) => /^\s*import\s+[\w.]*Config;/.test(l)) : '') || '';
  check(
    '🔴 useConfig=true 时接口类 import 了 Config（它们在 api 子包，Config 在 base 子包）',
    importLine.indexOf('.base.Config') >= 0,
    importLine.trim() || '没找到 import'
  );
  check(
    '测试类自己不在 base 包（否则 import 的是同包自己，多余且可能冲突）',
    on.ok && !/^package\s+[\w.]*\.base;/m.test(on.code),
    (on.code.split('\n').find((l) => l.startsWith('package ')) || '').trim()
  );

  const custom = cg.generate('java-restassured', { ...apiInput, useConfig: true, packageName: 'com.acme' });
  check(
    '换包名时 import 跟着走（com.acme.base.Config）',
    custom.ok && custom.code.indexOf('import com.acme.base.Config;') >= 0,
    ''
  );

  const base = cg.generate('java-playwright-base', { className: 'BaseTest', packageName: 'com.test', useConfig: true });
  check('基类 useConfig=true 读 browser.headless', base.ok && base.code.indexOf('browser.headless') >= 0, '');
  check(
    '基类不 import Config（它和 Config 同在 base 子包）',
    base.ok && !/import\s+[\w.]*\.Config;/.test(base.code),
    ''
  );
  const baseOff = cg.generate('java-playwright-base', { className: 'BaseTest', packageName: 'com.test' });
  check(
    '基类默认（关）= System.getProperty，与旧行为一致',
    baseOff.ok && baseOff.code.indexOf('System.getProperty("headless"') >= 0,
    ''
  );

  /* ============================================================
   * 3. configFile：写进产物当默认值，且过白名单
   * ============================================================ */
  const withFile = cg.generate('java-restassured', { ...apiInput, useConfig: true, configFile: 'config-staging.yaml' });
  check('configFile 进了产物', withFile.ok && withFile.code.indexOf('config-staging.yaml') >= 0, '');
  check(
    'configFile 是「默认值」形态（运行期仍可 -D 覆盖）',
    withFile.ok && /System\.getProperty\("configFile",\s*"config-staging\.yaml"\)/.test(withFile.code),
    (withFile.code.split('\n').find((l) => l.indexOf('Config.load(') >= 0) || '').trim()
  );

  const evil = cg.generate('java-restassured', { ...apiInput, useConfig: true, configFile: '../evil.yaml' });
  check('非法 configFile（路径穿越）被拒', evil.ok === false, evil.ok);

  const ignored = cg.generate('java-restassured', { ...apiInput, configFile: 'config-x.yaml' });
  check('useConfig=false 时 configFile 被忽略（不残留文件名）', ignored.ok && ignored.code.indexOf('config-x.yaml') < 0, '');

  /* ============================================================
   * 4. IPC 转发（这一层漏了，前面全白做）
   * ============================================================ */
  const basePayload = { targetKey: 'java-restassured', className: 'OrderApi', apiData: API_DATA };

  check('IPC 注册了 codegen:preview', typeof handlers['codegen:preview'] === 'function', Object.keys(handlers));
  check('IPC 注册了 codegen:save', typeof handlers['codegen:save'] === 'function', '');

  if (typeof handlers['codegen:preview'] === 'function') {
    const pOff = await handlers['codegen:preview'](null, { ...basePayload });
    check('IPC：不传 useConfig → 产物是硬编码', pOff.ok && codeOnly(pOff.code).indexOf('System.getProperty("baseUrl"') >= 0, '');

    const pOn = await handlers['codegen:preview'](null, { ...basePayload, useConfig: true });
    check(
      '🔴 IPC：useConfig=true 真的转给了生成器（产物读配置）',
      pOn.ok && pOn.code.indexOf('Config.get("env.baseUrl"') >= 0,
      '还是硬编码 → ipc-codegen 的 input 构造漏了字段'
    );

    const pFile = await handlers['codegen:preview'](null, {
      ...basePayload,
      useConfig: true,
      configFile: 'config-test.yaml'
    });
    check('🔴 IPC：configFile 也转过去了', pFile.ok && pFile.code.indexOf('config-test.yaml') >= 0, '');

    const pStr = await handlers['codegen:preview'](null, { ...basePayload, useConfig: 'true' });
    check(
      'IPC：useConfig 用严格布尔（字符串 "true" 不当真，避免意外开启）',
      pStr.ok && codeOnly(pStr.code).indexOf('System.getProperty("baseUrl"') >= 0,
      '字符串被当成了 true'
    );

    const pEvil = await handlers['codegen:preview'](null, {
      ...basePayload,
      useConfig: true,
      configFile: '../../etc/passwd'
    });
    check(
      'IPC：非法 configFile 不会把路径写进产物',
      pEvil.ok === false || pEvil.code.indexOf('/etc/passwd') < 0,
      pEvil.ok ? '写进了产物' : 'ok'
    );
  }

  /* ============================================================
   * 5. 前端：开关默认关，且请求里带了两个字段
   * ============================================================ */
  {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'CodegenPage.tsx'), 'utf8');
    check('前端：开关默认关闭（useState(false)）', /useState\(false\)/.test(pageSrc) && /useConfig/.test(pageSrc), '');
    check(
      '前端：两处 payload 都带了 useConfig / configFile',
      (pageSrc.match(/useConfig, configFile \}/g) || []).length === 2,
      (pageSrc.match(/useConfig, configFile \}/g) || []).length
    );
    check('前端：有「读取 config.yaml」开关条', /codegen-configbar/.test(pageSrc), '');
    check(
      '前端：开关打开时才显示配置下拉',
      /useConfig \? \(\s*<>[\s\S]{0,400}<Select/.test(pageSrc),
      ''
    );
  }

  /* ============================================================
   * 6. 生成目标元数据的单一事实源（v0.74.4）
   * ============================================================
   * 病历：同一个「有哪些生成目标」曾经在两处 —— codegen.js 的 TARGETS 和
   * src/mockApi.ts 手写的一份。v0.74.1 加配置读取器时漏了，v0.74.4 加登陆辅助/
   * DB 工具时又漏了。漏了不报错，只是**预览里看不到新目标**（真实环境正常），
   * 是最难查的那种不一致。现在元数据只有 codegenTargetMeta.js 一份。
   */
  {
    const meta = require(path.join(ROOT, 'shared', 'codegenTargetMeta.js'));
    const live = cg.listTargets();

    check(
      '元数据文件与生成器目标数一致（' + live.length + ' 个）',
      meta.TARGET_META.length === live.length,
      { meta: meta.TARGET_META.length, live: live.length }
    );

    const metaKeys = meta.TARGET_META.map((t) => t.key).sort();
    const liveKeys = live.map((t) => t.key).sort();
    check('两边的 key 集合完全一致', metaKeys.join(',') === liveKeys.join(','), { metaKeys, liveKeys });

    // 逐项比对 label/lang/kind —— 只比 key 会让「改了文案没同步」漏过去
    let mismatch = [];
    for (const m of meta.TARGET_META) {
      const t = live.find((x) => x.key === m.key);
      if (!t) continue;
      if (t.label !== m.label || t.lang !== m.lang || t.kind !== m.kind || t.desc !== m.desc) {
        mismatch.push(m.key);
      }
    }
    check('label / lang / kind / desc 逐项一致', mismatch.length === 0, mismatch);

    // mockApi 必须引用元数据，而不是再手写一份
    const mockSrc = fs.readFileSync(path.join(ROOT, 'src', 'mockApi.ts'), 'utf8');
    check(
      'mockApi 从 codegenTargetMeta 读（不再手写一份列表）',
      /from '\.\.\/shared\/codegenTargetMeta'/.test(mockSrc) && /targets: TARGET_META/.test(mockSrc),
      ''
    );
    check(
      'mockApi 里没有残留的手写目标数组（那种写法会再次漂）',
      !/codegenTargets: async \(\) => \(\{\s*ok: true,\s*targets: \[\s*\{ key:/.test(mockSrc),
      ''
    );
  }

  /* ============================================================
   * 7. P3/P4：四个新目标的关键产物特征
   * ============================================================ */
  {
    const loginJava = cg.generate('java-login-helper', { className: 'LoginHelper', packageName: 'com.test' });
    check('Java 登录辅助能生成', loginJava.ok === true, loginJava);
    check('它有 login(Page) 与 login(Page,String) 两个入口', loginJava.ok && (loginJava.code.match(/public static void login\(/g) || []).length === 2, '');
    check('它读 accounts.<label>.username', loginJava.ok && loginJava.code.indexOf('.username"') >= 0, '');
    check('它读 login.userSelector 等三个选择器', loginJava.ok && ['login.userSelector', 'login.passwordSelector', 'login.submitSelector'].every((k) => loginJava.code.indexOf(k) >= 0), '');
    check('找不到账号时明确报错（不是静默空值）', loginJava.ok && /throw new IllegalStateException/.test(loginJava.code), '');

    const loginPy = cg.generate('python-login-helper', { className: 'login_helper' });
    check('Python 登录辅助能生成', loginPy.ok === true, loginPy);
    check('它有 def login(', loginPy.ok && /def login\(/.test(loginPy.code), '');
    check('它 import config_loader', loginPy.ok && /from config_loader import/.test(loginPy.code), '');

    const dbJava = cg.generate('java-db-helper', { className: 'DbHelper', packageName: 'com.test' });
    check('Java DB 工具能生成', dbJava.ok === true, dbJava);
    check('有 query / queryOne / update', dbJava.ok && ['query(', 'queryOne(', 'update('].every((k) => dbJava.code.indexOf(k) >= 0), '');
    check('支持 mysql 与 sqlite 两种连接串', dbJava.ok && dbJava.code.indexOf('jdbc:mysql://') >= 0 && dbJava.code.indexOf('jdbc:sqlite:') >= 0, '');
    check('implements AutoCloseable（连接不会漏）', dbJava.ok && /implements AutoCloseable/.test(dbJava.code), '');
    check('参数化查询（不拼字符串，防注入）', dbJava.ok && /PreparedStatement/.test(dbJava.code), '');

    const dbPy = cg.generate('python-db-helper', { className: 'db_helper' });
    check('Python DB 工具能生成', dbPy.ok === true, dbPy);
    check('有 query / query_one / execute', dbPy.ok && ['def query(', 'def query_one(', 'def execute('].every((k) => dbPy.code.indexOf(k) >= 0), '');
    check('缺 pymysql 时给 pip 指引', dbPy.ok && /pip install pymysql/.test(dbPy.code), '');
    check('execute 有 commit / rollback', dbPy.ok && /conn\.commit\(\)/.test(dbPy.code) && /conn\.rollback\(\)/.test(dbPy.code), '');
  }

  /* ============================================================
   * 8. 配置驱动的辅助类在开关关闭时要警告
   * ============================================================ */
  {
    for (const key of ['java-login-helper', 'python-login-helper', 'java-db-helper', 'python-db-helper']) {
      const off = cg.generate(key, { className: 'X', packageName: 'com.test' });
      check(
        key + ' 在开关关闭时给出「依赖配置」警告',
        off.ok && (off.warnings || []).some((w) => w.indexOf('依赖配置') >= 0),
        off.warnings
      );
      const on = cg.generate(key, { className: 'X', packageName: 'com.test', useConfig: true });
      check(key + ' 在开关打开时不再警告依赖', on.ok && (on.warnings || []).every((w) => w.indexOf('依赖配置') < 0), on.warnings);
    }
  }

  /* ============================================================
   * 9. 跳转类型（v0.74.5：v0.74.3 我在这里栽过一次）
   * ============================================================
   * 病历：给「代码生成 → 新建配置」写的跳转是
   *     onNavigate({ kind: 'tool', tool: 'config' })   ← 两个字段都错
   *   正确是 { type: 'tool', key: 'config' }。
   *   因为 onNavigate 的参数类型是 `any`，编译器一个字没拦，
   *   用户点下去看到的是「未知页面：undefined」。
   *
   * 现在 Route 抽到了 src/route.ts，onNavigate 用 OnNavigate = (route: Route) => void。
   * 下面这些断言守的是「类型不被改回 any」和「跳转字段没写错」。
   */
  {
    const routeSrc = fs.readFileSync(path.join(ROOT, 'src', 'route.ts'), 'utf8');
    check('src/route.ts 存在且导出 Route', /export type Route\s*=/.test(routeSrc), '');
    check('src/route.ts 导出 OnNavigate', /export type OnNavigate\s*=\s*\(route:\s*Route\)\s*=>\s*void/.test(routeSrc), '');
    check('Route 是判别联合且用 type 字段', /type:\s*'tool';\s*key:\s*string/.test(routeSrc), '');

    const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'App.tsx'), 'utf8');
    check('App.tsx 从 ./route 引入 Route（不再本地定义）', /from '\.\/route'/.test(appSrc), '');
    check('App.tsx 不再自己定义 Route 联合', !/export type Route\s*=\s*\n?\s*\|?\s*\(FocusHolder/.test(appSrc), '');

    /* CodegenPage：跳转字段必须对，且类型不是 any */
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'CodegenPage.tsx'), 'utf8');
    check(
      'CodegenPage 的 onNavigate 用 OnNavigate（不是 any）',
      /onNavigate\?:\s*OnNavigate/.test(pageSrc) && !/onNavigate\?:\s*\(route:\s*any\)/.test(pageSrc),
      ''
    );
    check(
      '🔴 跳转写的是 { type: "tool", key: "config" }（不是 kind/tool）',
      pageSrc.indexOf("{ type: 'tool', key: 'config' }") >= 0 && pageSrc.indexOf("kind: 'tool'") < 0,
      (pageSrc.match(/onNavigate\(\{[^}]*\}\)/g) || []).slice(0, 3)
    );

    /* 全项目：不许再有 onNavigate?: (route: any) ——那是这类 bug 的口子。
     * 先剥注释：route.ts 和 App.tsx 的说明文字里都举了这个「错误写法」当例子，
     * 不剥就会把文档当违规（test-detail-placeholder 里有同样的教训）。 */
    const stripComments = (t) =>
      String(t)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!['node_modules', 'dist', 'release'].includes(e.name)) walk(f);
        } else if (/\.tsx?$/.test(f)) {
          const t = stripComments(fs.readFileSync(f, 'utf8'));
          if (/onNavigate\??:\s*\(route:\s*any\)\s*=>\s*void/.test(t)) {
            offenders.push(path.relative(ROOT, f));
          }
        }
      }
    };
    walk(path.join(ROOT, 'src'));
    check('全项目没有 onNavigate?: (route: any) 的口子（已剥注释）', offenders.length === 0, offenders);
  }

  /* ---------- 汇总 ---------- */
  const failed = results.filter((r) => !r.ok);
  console.log('===== 代码生成「是否读配置」链路测试 =====');
  for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('异步段炸了：', (e && e.stack) || e);
  process.exit(2);
});
