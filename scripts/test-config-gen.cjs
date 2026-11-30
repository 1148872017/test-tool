'use strict';
/**
 * 测试配置生成器（configGen / testngGen / configBlocks）的单元测试。
 *
 * ============================================================
 * 为什么这个套件值得写
 * ============================================================
 * 这两个生成器的产物是**直接交给用户的测试工程用的**：
 *   · config.yaml 里如果漏了占位符、或者混进了明文密码 → 密码泄露进 git；
 *   · testng.xml 里如果包名拼错 / XML 没转义 → 跑起来 ClassNotFound 或解析失败，
 *     而 IDE 里那个类看着好好的。
 *
 * 所以断言重点不在「字符串长得对不对」，而在：
 *   1. **明文密码永远不出现在产物里**（这条最重要）；
 *   2. 产物能被标准解析器读回（js-yaml / 手写 XML 结构检查）；
 *   3. 类型不退化（30000 是数字不是 "30000"）。
 *
 * 纯 unit 档：只读仓库文件，不碰本机资产。
 */
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const results = [];
const check = (name, cond, extra) =>
  results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra === undefined ? null : extra) });

const ROOT = path.join(__dirname, '..');
const { CONFIG_BLOCKS, blockByKey, requiredBlockKeys } = require(path.join(ROOT, 'shared', 'configBlocks.js'));
const { generateConfig, yamlScalar, envNameOf, localStamp } = require(path.join(ROOT, 'shared', 'configGen.js'));
const { generateTestNG, parseJavaClass, isValidClassName, xmlEscape } = require(path.join(ROOT, 'shared', 'testngGen.js'));

/* ============================================================
 * 1. 积木定义（唯一事实源）
 * ============================================================ */
check('积木清单非空', CONFIG_BLOCKS.length >= 5, CONFIG_BLOCKS.length);
check(
  '每块积木都有 key / label / fields',
  CONFIG_BLOCKS.every((b) => b.key && b.label && Array.isArray(b.fields) && b.fields.length),
  CONFIG_BLOCKS.map((b) => b.key)
);
check('积木 key 不重复', new Set(CONFIG_BLOCKS.map((b) => b.key)).size === CONFIG_BLOCKS.length, '');
check('环境与地址是必选块', requiredBlockKeys().indexOf('env') >= 0, requiredBlockKeys());
check('blockByKey 能取到', !!blockByKey('db') && blockByKey('nope') === null, '');

/* ============================================================
 * 2. configGen：安全底线 —— 明文密码绝不出现
 * ============================================================ */
const PLAIN = '这是明文密码不该出现';
const full = generateConfig({
  blocks: {
    env: { name: 'test', baseUrl: 'https://test.asset.local/admin', apiPrefix: '/api' },
    db: {
      host: '127.0.0.1',
      port: 3306,
      database: 'test_order',
      user: 'root',
      password: PLAIN, // ← 故意传明文，生成器必须忽略它
      charset: 'utf8mb4'
    },
    accounts: {
      items: [
        { label: '管理员', account: 'admin', password: PLAIN },
        { label: '云服务器', account: '13456686126', password: PLAIN }
      ]
    },
    browser: { name: 'chromium', headless: true, timeoutMs: 30000, retry: 0 },
    report: { allureDir: 'allure-results', logLevel: 'INFO', screenshotOnFail: true },
    variables: { items: ['tenantId=demo', 'orderPrefix=TT'] }
  },
  generatedAt: '2026-11-30 12:00:00',
  toolVersion: '0.74.0'
});

check('生成成功', full.ok === true, full.warnings);
check('🔴 明文密码没有出现在产物里', full.code.indexOf(PLAIN) < 0, '明文泄露！');
check('db.password 是 ${DB_PASSWORD} 占位符', /password: \$\{DB_PASSWORD\}/.test(full.code), '');
check(
  '账号密码是占位符（中文用途名用账号名兜底）',
  /\$\{ACCOUNT_ADMIN\}/.test(full.code) && /\$\{ACCOUNT_13456686126\}/.test(full.code),
  full.secrets
);
check(
  '文件头列出了要设置的环境变量',
  full.code.indexOf('DB_PASSWORD') >= 0 && /运行前请先设置/.test(full.code),
  ''
);

/* ============================================================
 * 3. configGen：产物能被标准 YAML 解析器读回，类型不退化
 * ============================================================ */
let doc = null;
try {
  doc = yaml.load(full.code);
} catch (e) {
  doc = null;
}
check('产物能被 js-yaml 解析', !!doc, '解析失败');

if (doc) {
  check('meta.schema 是数字', doc.meta && doc.meta.schema === 1, doc.meta && doc.meta.schema);
  check('env.baseUrl 原样保留', doc.env && doc.env.baseUrl === 'https://test.asset.local/admin', doc.env && doc.env.baseUrl);
  check('db.port 是数字不是字符串', typeof doc.db.port === 'number' && doc.db.port === 3306, typeof doc.db.port);
  check('browser.timeoutMs 是数字', typeof doc.browser.timeoutMs === 'number', typeof doc.browser.timeoutMs);
  check('browser.headless 是布尔', doc.browser.headless === true, typeof doc.browser.headless);
  check('browser.retry=0 仍是数字（不是布尔 false）', doc.browser.retry === 0, doc.browser.retry);
  check('report.screenshotOnFail 是布尔', doc.report.screenshotOnFail === true, typeof doc.report.screenshotOnFail);
  check('账号用户名正确', doc.accounts && doc.accounts['管理员'] && doc.accounts['管理员'].username === 'admin', '');
  check('variables 解析成键值', doc.variables && doc.variables.tenantId === 'demo', doc.variables);
  check('11 位手机号被引号保护成字符串', doc.accounts['云服务器'].username === '13456686126', typeof doc.accounts['云服务器'].username);
}

/* ============================================================
 * 4. configGen：必填校验与「勾了没填」的提示
 * ============================================================ */
{
  const noUrl = generateConfig({ blocks: { env: { name: 'test', baseUrl: '' } } });
  check('缺根地址时 ok=false', noUrl.ok === false, noUrl.ok);
  check('缺根地址时给出明确原因', /根地址/.test(noUrl.warnings.join('')), noUrl.warnings);

  const noName = generateConfig({ blocks: { env: { name: '', baseUrl: 'https://x.local' } } });
  check('缺环境标识时仍能生成（只是警告）', noName.ok === true && /环境标识/.test(noName.warnings.join('')), noName.warnings);

  const emptyDb = generateConfig({ blocks: { env: { name: 't', baseUrl: 'https://x.local' }, db: {} } });
  check(
    '勾了数据库却没填 → 提示「YAML 里不会出现 db 段」',
    emptyDb.ok === true && /不会出现 db 段/.test(emptyDb.warnings.join('')),
    emptyDb.warnings
  );
  check('勾了但没填的块确实没输出空段', !/\ndb:/.test(emptyDb.code), '');
}

/* ============================================================
 * 5. configGen：标量转义
 * ============================================================ */
check('数字原样输出', yamlScalar(30000) === '30000', yamlScalar(30000));
check('布尔原样输出', yamlScalar(true) === 'true', yamlScalar(true));
check('空字符串输出 ""', yamlScalar('') === '""', yamlScalar(''));
check('数字样子的字符串加引号（防 0001 变 1）', yamlScalar('0001') === '"0001"', yamlScalar('0001'));
check('yes/no 这类 YAML 布尔的字符串加引号', yamlScalar('yes') === '"yes"', yamlScalar('yes'));
check('占位符裸输出（不加引号）', yamlScalar('${DB_PASSWORD}') === '${DB_PASSWORD}', yamlScalar('${DB_PASSWORD}'));
check('含冒号的值加引号', yamlScalar('a:b') === '"a:b"', yamlScalar('a:b'));
check(
  '含双引号的值被转义',
  yamlScalar('a"b') === '"a\\"b"',
  yamlScalar('a"b')
);

/* ============================================================
 * 6. configGen：环境变量名推导
 * ============================================================ */
check('camelCase → SNAKE', envNameOf('testAdminPassword', 'ACCOUNT') === 'ACCOUNT_TEST_ADMIN_PASSWORD', '');
check('中文剥空后用兜底值', envNameOf('管理员', 'ACCOUNT', ['admin']) === 'ACCOUNT_ADMIN', '');
check('兜底也没有时退回 SECRET', envNameOf('管理员', 'ACCOUNT') === 'ACCOUNT_SECRET', '');
check('本地时间戳格式 YYYY-MM-DD HH:mm:ss', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(localStamp()), localStamp());

/* ============================================================
 * 7. testngGen：生成与转义
 * ============================================================ */
const ng = generateTestNG({
  suiteName: '回归 & 冒烟',
  parallel: 'classes',
  threadCount: 3,
  parameters: [
    { name: 'env', value: 'test' },
    { name: 'query', value: 'a=1&b=2' }
  ],
  allureListener: true,
  verbose: true,
  tests: [
    { name: '登录', classes: ['com.how2j.LoginTest', 'com.how2j.OrderTest'] },
    { name: '冒烟', classes: ['com.how2j.api.SmokeTest'] }
  ],
  generatedAt: '2026-11-30 12:00:00'
});
check('testng 生成成功', ng.ok === true, ng.warnings);
check('统计 2 组 3 个类', ng.stats.tests === 2 && ng.stats.classes === 3, ng.stats);
check('有 DOCTYPE', ng.code.indexOf('<!DOCTYPE suite SYSTEM') >= 0, '');
check('有 Allure 监听器', ng.code.indexOf('AllureTestNg') >= 0, '');
check('有 parallel + thread-count', /parallel="classes"/.test(ng.code) && /thread-count="3"/.test(ng.code), '');
check('套件名做了 XML 转义', ng.code.indexOf('&amp;') >= 0, '');
check('参数值里的 & 被转义', ng.code.indexOf('a=1&amp;b=2') >= 0, '');
check('类名是全限定名', ng.code.indexOf('com.how2j.LoginTest') >= 0, '');

/* XML 结构自检：标签成对（不引第三方 XML 库） */
{
  const opens = (ng.code.match(/<(suite|test|classes)\b/g) || []).length;
  const closes = (ng.code.match(/<\/(suite|test|classes)>/g) || []).length;
  check('suite/test/classes 标签成对', opens === closes, { opens, closes });
}

/* ============================================================
 * 8. testngGen：边界
 * ============================================================ */
check('没有类时 ok=false', generateTestNG({ tests: [] }).ok === false, '');
{
  const bad = generateTestNG({ tests: [{ name: 'x', classes: ['坏类名', 'com.ok.Fine'] }] });
  check('非法类名被跳过并警告', bad.stats.classes === 1 && /类名不合法/.test(bad.warnings.join('')), bad.warnings);
}
check('parallel=none 时不写 parallel 属性', !/parallel=/.test(generateTestNG({ tests: [{ name: 'x', classes: ['a.B'] }] }).code), '');
{
  const huge = generateTestNG({ parallel: 'methods', threadCount: 9999, tests: [{ name: 'x', classes: ['a.B'] }] });
  check('线程数上限 64（防拖死机器）', /thread-count="64"/.test(huge.code), '');
}
{
  const dup = generateTestNG({
    parameters: [{ name: 'env', value: 'a' }, { name: 'env', value: 'b' }],
    tests: [{ name: 'x', classes: ['a.B'] }]
  });
  check('重复参数只留第一个并警告', (dup.code.match(/name="env"/g) || []).length === 1 && /参数名重复/.test(dup.warnings.join('')), dup.warnings);
}

/* ============================================================
 * 9. 类名校验 / XML 转义 / Java 解析
 * ============================================================ */
check('全限定名通过', isValidClassName('com.foo.Bar') === true, '');
check('简单类名通过', isValidClassName('Bar') === true, '');
check('内部类 $ 通过', isValidClassName('com.foo.Bar$Inner') === true, '');
check('中文类名拒绝', isValidClassName('坏类名') === false, '');
check('数字开头拒绝', isValidClassName('1abc') === false, '');
check('空段拒绝', isValidClassName('com..Bar') === false, '');
check('XML 五个特殊字符全转义', xmlEscape(`a&b<c>d"e'f`) === 'a&amp;b&lt;c&gt;d&quot;e&apos;f', '');

check('解析出 package + class', (parseJavaClass('package com.how2j;\npublic class LoginTest {}') || {}).fqn === 'com.how2j.LoginTest', '');
check('无 package 时用简单类名', (parseJavaClass('public final class Bare {}') || {}).fqn === 'Bare', '');
check(
  '优先取 public class（跳过前面的 helper 类）',
  (parseJavaClass('package a.b;\nclass Helper {}\npublic class Real {}') || {}).className === 'Real',
  ''
);
check('不是 Java 源码时返回 null', parseJavaClass('hello world') === null, '');

/* ============================================================
 * 10. 台账（codegen_outputs）与迁移对齐
 * ============================================================ */
{
  const migrations = require(path.join(ROOT, 'electron', 'migrations.js'));
  check('CODEGEN_OUTPUTS_DDL 已导出', typeof migrations.CODEGEN_OUTPUTS_DDL === 'string' && migrations.CODEGEN_OUTPUTS_DDL.length > 100, '');
  check('DDL 里 fqn 唯一索引（同一类不翻倍）', /UNIQUE INDEX[^;]*idx_codegen_fqn[^;]*\(fqn\)/i.test(migrations.CODEGEN_OUTPUTS_DDL), '');
  check('DDL 里 package_name 非空（NULL 会让唯一索引失效）', /package_name\s+TEXT\s+NOT NULL/i.test(migrations.CODEGEN_OUTPUTS_DDL), '');
  check(
    '有 to:9 的迁移，且只建表不搬数据',
    migrations.MIGRATIONS.some((m) => m.to === 9 && /CODEGEN_OUTPUTS_DDL/.test(String(m.run))),
    migrations.MIGRATIONS.map((m) => m.to)
  );
  check('SCHEMA_VERSION >= 9', migrations.SCHEMA_VERSION >= 9, migrations.SCHEMA_VERSION);
}

/* ============================================================
 * 11. IPC / preload 四个新方法都接通了
 * ============================================================ */
{
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  for (const [method, channel] of [
    ['codegenOutputs', 'codegen:outputs'],
    ['codegenOutputRemove', 'codegen:outputs:remove'],
    ['codegenScanJava', 'codegen:scanJava'],
    ['configSave', 'config:save']
  ]) {
    check('preload 有 ' + method + ' → ' + channel, new RegExp(method + ":\\s*\\([^)]*\\)\\s*=>\\s*invoke\\('" + channel + "'").test(preload), '');
  }
  const mock = fs.readFileSync(path.join(ROOT, 'src', 'mockApi.ts'), 'utf8');
  check('mockApi 实现了 4 个新方法（预览模式不炸）', ['codegenOutputs', 'codegenOutputRemove', 'codegenScanJava', 'configSave'].every((m) => new RegExp(m + ':').test(mock)), '');
}

/* ============================================================
 * 12. v0.74.1 第二阶段：生成的代码改成读配置
 * ============================================================ */
{
  const codegen = require(path.join(ROOT, 'shared', 'codegen.js'));

  /** 只检查代码行：注释里写「以前是 System.getProperty(...)」是说明文字，不算违规 */
  const codeOnly = (text) =>
    String(text || '')
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|#)/.test(l))
      .join('\n');

  const apiInput = {
    api: {
      name: '创建订单',
      method: 'POST',
      url: '/order',
      module: '订单',
      paramTable: '[]',
      body: '{}',
      bodyType: 'json'
    }
  };

  const java = codegen.generate('java-restassured', apiInput);
  check('Java REST Assured 仍能生成', java.ok === true, java);
  check('Java 从 Config 读 baseUrl', java.ok && java.code.indexOf('Config.get("env.baseUrl"') >= 0, '');
  check('Java 调用了 Config.load()', java.ok && java.code.indexOf('Config.load()') >= 0, '');
  check(
    'Java 代码行里没有硬编码 baseUrl（注释里提到旧写法是允许的）',
    java.ok && codeOnly(java.code).indexOf('System.getProperty("baseUrl') < 0,
    ''
  );

  const py = codegen.generate('python-pytest', apiInput);
  check('Python pytest 仍能生成', py.ok === true, py);
  check('Python import config_loader', py.ok && /from config_loader import/.test(py.code), '');
  check('Python 从 cfg_get 读 BASE_URL', py.ok && py.code.indexOf('cfg_get("env.baseUrl"') >= 0, '');
  check('Python 代码行里没有硬编码 BASE_URL', py.ok && codeOnly(py.code).indexOf('BASE_URL = "http://localhost') < 0, '');

  /* 两个配置读取器本身 */
  const jc = codegen.generate('java-config', { className: 'Config', packageName: 'com.how2j.config' });
  check('java-config 产出 Config.java', jc.ok === true && jc.filename === 'Config.java', jc.filename);
  check('Config.java 有 snakeyaml import', jc.ok && jc.code.indexOf('org.yaml.snakeyaml.Yaml') >= 0, '');
  check('Config.java 带 Maven 依赖说明', jc.ok && /<artifactId>snakeyaml<\/artifactId>/.test(jc.code), '');
  /*
   * Java 里要的是 "\\." （两个反斜杠）—— 少一层就变成 "\.，javac 直接报
   * illegal escape character。模板的转义层级很容易差一层，这里钉死。
   */
  const splitLine = (jc.code.split('\n').find((l) => l.indexOf('path.split') >= 0) || '').trim();
  check(
    'Config.java 的 split 正则用两个反斜杠（少一层 javac 就报 illegal escape）',
    splitLine.indexOf('"\\\\"'.slice(0, 0) + 'split("\\\\.")') >= 0,
    splitLine
  );
  check(
    'Config.java 有 get / getInt / getBool 三个取值口',
    jc.ok && ['get(', 'getInt(', 'getBool('].every((m) => jc.code.indexOf(m) >= 0),
    ''
  );

  const pc = codegen.generate('python-config', { className: 'config_loader' });
  check('python-config 产出 config_loader.py', pc.ok === true && pc.filename === 'config_loader.py', pc.filename);
  check('config_loader.py 有 import yaml', pc.ok && pc.code.indexOf('import yaml') >= 0, '');
  check(
    'config_loader.py 有 load/get/get_int/get_bool',
    pc.ok && ['def load', 'def get', 'def get_int', 'def get_bool'].every((m) => pc.code.indexOf(m) >= 0),
    ''
  );
  check('缺 pyyaml 时给出 pip install 指引（不是裸 ImportError）', pc.ok && /pip install pyyaml/.test(pc.code), '');

  /* 目标登记 */
  const targets = codegen.listTargets();
  check('生成目标 9 个（原 7 + 两个配置读取器）', targets.length === 9, targets.length);
  check('java-config 是 base 类（不需要数据源）', targets.some((t) => t.key === 'java-config' && t.kind === 'base'), '');
  check('python-config 是 base 类', targets.some((t) => t.key === 'python-config' && t.kind === 'base'), '');
}

/* ============================================================
 * 13. v0.74.1：账号从「网站管理」带入时的数据形态
 * ============================================================ */
{
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'ConfigPage.tsx'), 'utf8');
  check('配置页读 sites 集合来带账号', /api\.records\('sites'\)/.test(pageSrc), '');
  check(
    '配置页兼容 accounts 的两种形态（数组 / JSON 字符串）',
    /typeof raw === 'string'/.test(pageSrc) && /JSON\.parse\(raw\)/.test(pageSrc),
    ''
  );
  check(
    '带账号时不读密码字段（配置里只有占位符）',
    !/a\.password|\.password\b/.test(pageSrc) || /不读密码/.test(pageSrc),
    '可能读了密码'
  );
  check(
    '勾选结果写回 items（configGen 认的形态）',
    /items:.*siteAccounts/.test(pageSrc) || /setValues\(\(prev\) => \(\{ \.\.\.prev, accounts:/.test(pageSrc),
    ''
  );
}

/* ============================================================
 * 14. v0.74.2：UI 布局的两个坑（开关被拉伸、URL 输入框太窄）
 * ============================================================ */
{
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'ConfigPage.tsx'), 'utf8');

  /*
   * 实测坑：`.config-field` 是 flex-direction: column，默认 align-items: stretch，
   * 于是 antd Switch（本该 28×16）被拉到和字段一样宽（190×16），像一根横条。
   * 修法是让开关按自身宽度排列 —— 这条断言守的就是那一行 CSS 别被删掉。
   */
  const fieldBlock = (() => {
    const i = css.indexOf('.config-field {');
    return i >= 0 ? css.slice(i, i + 1200) : '';
  })();
  check(
    'v0.74.2：.config-field 里的 Switch 不参与横向拉伸（align-self: flex-start）',
    /\.config-field\s*>\s*\.ant-switch\s*\{[^}]*align-self:\s*flex-start/.test(css),
    fieldBlock.slice(0, 200)
  );
  check(
    'v0.74.2：Switch 同时排除了 flex-grow（flex: none）',
    /\.config-field\s*>\s*\.ant-switch\s*\{[^}]*flex:\s*none/.test(css),
    ''
  );

  /* URL 类字段在 420px 左栏里两列排会只剩 ~190px，连 placeholder 都显示不全 */
  const envBlock = CONFIG_BLOCKS.find((b) => b.key === 'env');
  const baseUrlField = envBlock && envBlock.fields.find((f) => f.key === 'baseUrl');
  check('v0.74.2：根地址字段标了 wide（占满整行）', !!(baseUrlField && baseUrlField.wide === true), baseUrlField && baseUrlField.wide);
  check(
    'v0.74.2：配置页按 wide / list / accountRefs 决定是否占整行',
    /f\.type === 'list' \|\| f\.type === 'accountRefs' \|\| f\.wide === true/.test(pageSrc),
    ''
  );
}

/* ---------- 汇总 ---------- */
const failed = results.filter((r) => !r.ok);
console.log('===== 测试配置生成器测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
