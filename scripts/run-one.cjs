'use strict';
/**
 * npm run test:one -- <套件名> —— 只跑一个套件（P2：拆掉第二套注册表）
 *
 * ============================================================
 * 为什么需要这个入口
 * ============================================================
 * package.json 里原来挂着 40 多个 `test:jmx` / `test:curl` / `test:runner` 这种逐套件脚本。
 * 那是**第二套注册表**：新增套件要改两处（suites.cjs + package.json），
 * 删/改名的套件忘了删脚本，`npm run test:xxx` 就直接 ENOENT，
 * 而 suites.cjs 那份清单才是 runner 真正认的 —— 两份清单迟早不一致。
 *
 * 现在唯一事实源是 scripts/lib/suites.cjs，本脚本只负责「按名字取出一个来跑」。
 * 统计口径（跳过数、零断言判红、infra 归类）全部复用 runner.runTier，不再另写一套。
 *
 * 用法：
 *   npm run test:one -- test-jmx.cjs
 *   npm run test:one -- test-gui-smoke
 *   node scripts/run-one.cjs test-curl.cjs
 *
 * 退出码：0 通过 / 1 失败（含「名字没登记」「套件不存在」）
 */
const fs = require('fs');
const path = require('path');
const { unit, env, NOT_A_SUITE } = require('./lib/suites.cjs');
const { runTier, validateSuites } = require('./lib/runner.cjs');

const SCRIPTS_DIR = __dirname;

function usage(reason) {
  if (reason) console.error('参数有问题：' + reason);
  console.error('');
  console.error('用法：npm run test:one -- <套件文件名>');
  console.error('  npm run test:one -- test-jmx.cjs');
  console.error('  npm run test:one -- test-gui-smoke        # 后缀 .cjs 可省');
  console.error('');
  console.error('可用的套件名在 scripts/lib/suites.cjs（unit ' + unit.length + ' 个 / env ' + env.length + ' 个）。');
  console.error('要跑整档：npm test（unit）/ npm run test:env（env）/ npm run test:all（全量）。');
  process.exit(1);
}

/* 只取第一个位置参数：npm 传参时中间会有 `--`，flags 一律忽略 */
const positional = process.argv.slice(2).filter((a) => a && a.charAt(0) !== '-');
if (!positional.length) usage('没给套件名');

let name = positional[0].split(/[\\/]/).pop();
if (!/\.cjs$/i.test(name)) name += '.cjs';

if (!fs.existsSync(path.join(SCRIPTS_DIR, name))) {
  usage('scripts/ 下没有 ' + name);
}

/* 分档表与磁盘对账：名字对不上就别跑，先修表（防止「以为是这个套件，其实跑的是空气」） */
if (!validateSuites()) process.exit(1);

let tier = '';
if (unit.indexOf(name) >= 0) tier = 'unit';
else if (env.indexOf(name) >= 0) tier = 'env';
else if (NOT_A_SUITE.indexOf(name) >= 0) tier = 'tool';

if (!tier) {
  console.error('');
  console.error(name + ' 没登记在 scripts/lib/suites.cjs 里：');
  console.error('  · 是业务测试套件 → 加进 unit 或 env 档（否则 npm test 永远跑不到它）；');
  console.error('  · 是工具脚本（跑环境/跑自检那种）→ 加进 NOT_A_SUITE。');
  console.error('这就去改，本脚本不替你猜。');
  process.exit(1);
}

console.log('[run-one] ' + name + ' 属于 ' + tier + ' 档（唯一注册表：scripts/lib/suites.cjs）');

/*
 * 工具脚本（NOT_A_SUITE：跑前置检查 / 跑自检那种）不走套件统计。
 * 它们的契约是「退出码 + 自己那份报告」，本来就没有 `X/Y passed`；
 * 硬套 runTier 的「零断言 = 失败」会把一个正常的工具判成红（实测踩到：test-preflight）。
 */
if (tier === 'tool') {
  console.log('[run-one] 工具脚本只看退出码，不做断言统计。');
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, name)], { cwd: path.resolve(SCRIPTS_DIR, '..'), stdio: 'inherit' });
  if (r.error || r.status === null) {
    console.error('[run-one] 这个工具没跑起来：' + ((r.error && (r.error.code || r.error.message)) || 'status=null'));
    process.exit(1);
  }
  console.log('[run-one] ' + name + ' 退出码 ' + r.status);
  process.exit(r.status);
}

/*
 * env 档的套件按契约依赖本机真实资产：先跑一遍前置检查，但**只提示不拦截**。
 * 为什么不像 npm run test:env 那样直接拦：单套件的诉求是「我就要跑这一个」，
 * 比如 test-gui-smoke 其实不读那 4 个目录，被目录检查挡在门外就变成另一种假红。
 * 真缺件时套件自己会报错，退出码照样是红的。
 */
if (tier === 'env') {
  const { checkDirs, printReport } = require('./lib/preflight.cjs');
  if (!printReport(checkDirs())) {
    console.warn('');
    console.warn('[run-one] 上面是 env 档的前置检查结果。单套件模式不拦你，照跑；');
    console.warn('          但套件若真的读那些目录，它自己会红 —— 那时再补目录或改跑 npm test。');
    console.warn('');
  }
}

process.exit(runTier('one', [name]));
