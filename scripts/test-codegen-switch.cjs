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
