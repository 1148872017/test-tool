'use strict';
/**
 * 安装器脚本（build/installer.nsh）的守卫测试。
 *
 * 为什么需要这个套件：
 *   build/installer.nsh 有 380 行，是这个项目里唯一「改了却完全没有自动验证」的
 *   交付物 —— 它只在真正打安装包时才会被 makensis 编译，而打包不是每轮都跑。
 *   里面有几条一旦静默失效就会造成真实后果的逻辑：
 *     · 安装前杀进程（否则文件占用装不干净）
 *     · MessageBox 的静默分支（否则应用内更新 /S 安装会卡死）
 *     · 卸载时数据可选删除（删错就是数据事故）
 *
 * 借鉴 snow-shot：它给安装器写了一整套 .nsi 测试。
 * 我们的安装器是 NSIS 片段、没法在 node 里执行，所以这里做**结构守卫**：
 * 断言关键逻辑存在、断言危险写法不出现。
 *
 * 纯 unit 档：只读仓库文件，不碰本机资产。
 */
const fs = require('fs');
const path = require('path');

const results = [];
const check = (name, cond, extra) =>
  results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra === undefined ? null : extra) });

const ROOT = path.join(__dirname, '..');
const NSH = path.join(ROOT, 'build', 'installer.nsh');
const src = fs.readFileSync(NSH, 'utf8');

/** 去注释：注释里会写「MessageBox」这类字样解释历史，别把它们当真实代码 */
function stripComments(text) {
  return String(text)
    .split(/\r?\n/)
    .filter((l) => !/^\s*;/.test(l))
    .map((l) => l.replace(/\s;.*$/, ''))
    .join('\n');
}
const code = stripComments(src);

/* ============================================================
 * 1. 五个 electron-builder 钩子宏都在
 * ============================================================ */
for (const macro of ['customHeader', 'customInit', 'customInstall', 'customFinishPage', 'customUnInstall']) {
  check(
    '安装器定义了 ' + macro + '（electron-builder 的钩子）',
    new RegExp('^\\s*!macro\\s+' + macro + '\\b', 'm').test(code),
    'missing ' + macro
  );
}

/* ============================================================
 * 2. v0.73.6 编译期契约断言
 * ============================================================
 * electron-builder 升一版，模板行号/宏顺序可能变，我们的依赖就静默失效。
 * 断言必须能在编译期把这件事变成「打包失败」。
 */
check(
  'v0.73.6：有 SnowAssertRequiredDefines（缺 define 就 !error）',
  /!macro\s+SnowAssertRequiredDefines/.test(code),
  'missing'
);
check(
  'v0.73.6：断言里至少覆盖 6 个 electron-builder define',
  (code.match(/!ifndef\s+[A-Z_]+/g) || []).length >= 6,
  (code.match(/!ifndef\s+[A-Z_]+/g) || []).map((s) => s.trim())
);
check(
  'v0.73.6：断言用的是 !error（编译期失败），不是普通 MessageBox',
  /!error\s+"/.test(code),
  'no !error'
);
check(
  'v0.73.6：断言挂在 customInit 里（宏展开时才检查，那时 define 已就绪）',
  /!macro\s+customInit[\s\S]{0,400}!insertmacro\s+SnowAssertRequiredDefines/.test(code),
  '断言没挂在 customInit 里'
);
check(
  'v0.73.6：断言了 MUI_PAGE_FINISH 已就绪（上游 include 顺序变了要报错）',
  /!ifmacrondef\s+MUI_PAGE_FINISH/.test(code),
  'missing MUI_PAGE_FINISH probe'
);

/* ============================================================
 * 3. 静默安装：每个「独立执行路径」的 MessageBox 都要能被绕过
 * ============================================================
 * 这是应用内更新（installer.exe /S）能不能用的前提：
 * 静默安装时如果卡在一个没人点的 MessageBox 上，用户看到的是「点了安装没反应」。
 *
 * 卸载页里的 MessageBox 不算：静默卸载不渲染页面，那些回调根本不会执行。
 */
{
  // 只看 customInit / customInstall 这些「安装路径」宏里的 MessageBox
  const installMacros = ['customInit', 'customInstall', 'customHeader'];
  let inScope = '';
  for (const m of installMacros) {
    const i = code.indexOf('!macro ' + m);
    if (i < 0) continue;
    const end = code.indexOf('!macroend', i);
    inScope += code.slice(i, end > 0 ? end : i + 3000);
  }
  const boxes = (inScope.match(/MessageBox\b/g) || []).length;
  const silentGuards = (inScope.match(/IfSilent\b/g) || []).length;
  check(
    'v0.73.6：安装路径里的每个 MessageBox 都有 IfSilent 分支（静默安装不会被弹窗卡住）',
    boxes > 0 && silentGuards >= boxes,
    { messageBoxes: boxes, ifSilent: silentGuards }
  );
  check(
    'v0.73.6：MessageBox 都带 /SD 默认值（非交互环境也有确定行为）',
    (inScope.match(/\/SD\s+ID[A-Z]+/g) || []).length >= boxes,
    (inScope.match(/\/SD\s+ID[A-Z]+/g) || []).length
  );
  check(
    'v0.73.6：卸载页回调编在 BUILD_UNINSTALLER 块里（只进卸载器，安装器里根本不存在）',
    /!ifdef\s+BUILD_UNINSTALLER[\s\S]*un\.DataPageLeave/.test(code),
    '卸载页回调不在 BUILD_UNINSTALLER 块里'
  );
}

/* ============================================================
 * 4. 进程检测：靠退出码，不靠本地化文案
 * ============================================================
 * tasklist 的输出随系统语言变（中文「信息: 没有运行的任务…」/ 英文「INFO: No tasks…」），
 * 硬编码任何一种都会在另一种语言的系统上 100% 误判成「正在运行」。
 */
check(
  '进程检测用 find 的退出码判断（与系统语言无关）',
  /tasklist[^\n]*\|\s*find[^\n]*>nul/.test(code) && /StrCmp\s+\$R2\s+"0"/.test(code),
  'not using find exit code'
);
check(
  '进程检测不硬编码 tasklist 的本地化文案',
  !/没有运行的任务匹配指定标准/.test(code) && !/No tasks are running which match/.test(code),
  'localized text hardcoded'
);
check(
  '杀进程后循环确认真的退出（Electron 有多个子进程）',
  /taskkill\s+\/f\s+\/im/.test(code) && /checkLoop:/.test(code) && /IntCmp\s+\$R6\s+10/.test(code),
  'no wait loop'
);
check(
  '静默安装会自动杀进程（IfSilent 跳转到 doKillApp）',
  /IfSilent\s+doKillApp/.test(code),
  'silent install does not kill'
);

/* ============================================================
 * 5. 卸载：数据默认保留
 * ============================================================ */
check(
  '卸载时 $DeleteUserData 初始为 0（默认保留）',
  /StrCpy\s+\$DeleteUserData\s+"0"/.test(code),
  'no default'
);
check(
  '只有明确勾选才删数据（$DeleteUserData == "1"）',
  /\$\{If\}\s+\$DeleteUserData\s*==\s*"1"/.test(code),
  'no guard'
);
check(
  '删除的目标是数据目录（$DataDirAppData / $DataDirDocuments），不是安装目录',
  /RMDir\s+\/r\s+"\$DataDirAppData"/.test(code) && /RMDir\s+\/r\s+"\$DataDirDocuments"/.test(code),
  'wrong delete target'
);
check(
  '安装目录本身不由本脚本删除（交给 electron-builder，避免双重语义）',
  !/RMDir\s+\/r\s+"\$INSTDIR"/.test(code),
  'this script deletes $INSTDIR'
);
check(
  '卸载页明确告知「不会删已装的 JDK/Python/Maven/JMeter/Playwright」',
  /不会删除/.test(src) && /JDK/.test(src) && /Playwright/.test(src),
  'no env disclaimer'
);
/* v0.73.6：安装目录是整目录删除，这个边界必须在卸载页说清楚 */
check(
  'v0.73.6：卸载页明确说「安装目录会被整个删除，别在里面放自己的文件」',
  /安装目录（程序文件所在处）会被整个删除/.test(src) && /不要在里面存放自己的文件/.test(src),
  'no install-dir warning'
);
check(
  'v0.73.6：卸载时先清掉自己创建的图标文件（app-*.ico）',
  /Delete\s+"\$INSTDIR\\app-\*\.ico"/.test(code),
  'no owned icon cleanup'
);

/* ============================================================
 * 6. 图标缓存方案（带版本号的文件名）
 * ============================================================ */
check(
  '图标复制成带版本号的文件名（Windows 图标缓存自然失效）',
  /app-\$\{VERSION\}\.ico/.test(code),
  'no versioned icon'
);
check(
  '快捷方式不删只覆盖（删了会破坏安装完成后的启动）',
  !/Delete\s+"\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk"/.test(code) && /CreateShortCut\s+"\$DESKTOP/.test(code),
  'shortcut delete/create pattern'
);

/* ============================================================
 * 7. 完成页自己实现启动（不依赖 $launchLink）
 * ============================================================ */
check(
  '完成页用 ExecShell 直接启动 exe（不走可能还没被索引的快捷方式）',
  /ExecShell\s+"open"\s+"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"/.test(code),
  'no direct exe launch'
);
check(
  '完成页没有用 StdUtils.ExecShellAsUser（那时它还没加载）',
  !/StdUtils\.ExecShellAsUser/.test(code),
  'uses StdUtils'
);

/* ---------- 汇总 ---------- */
const failed = results.filter((r) => !r.ok);
console.log('===== 安装器脚本守卫测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
