/**
 * 页面元素（elements 字段）的纯逻辑 —— 评审报告 §3.6 A8 / §4.6 S6。
 *
 * 为什么外迁：
 *   PageElementsEditor.tsx 原来把「elements 的解析/序列化、实时校验的状态机、
 *   reopen 的重试判据」和 React 组件混在一个文件里（1300 多行），导致两件很实际的事：
 *     1. 想验一条会丢数据的规则（比如「外部 value 到达后必须回填」），得先把它从组件里挖出来，
 *        于是测试只能退化成对源码做正则检查 —— 测的是「代码长什么样」，不是「行为对不对」；
 *     2. 别的页面（CodegenPage / RecordDetail / RecordForm）要用这些函数，只能从
 *        「components 里的一个编辑器组件」import，依赖方向是反的。
 *
 * 外迁边界（刻意划死，报告要求「不做一次性重写」）：
 *   · 只搬**纯函数** + 它们需要的两个类型；
 *   · 搬的是函数体原样，一行逻辑都没改；
 *   · 定位方式的元数据表（MODE_LABEL / LOCATOR_MODE_*）**留在组件里**：
 *     那是界面文案，而且 scripts/test-locator-mode.cjs 有一批源码守卫直接盯着
 *     组件文件里的那张表（下拉顺序、十项齐全）。表跟着函数一起搬走，守卫就失去意义了 ——
 *     这轮不值得为了「更干净」去动别人的测试。
 *   · 读写 localStorage 的三个函数（readSniffBrowser / writeSniffBrowser / readLegacyRecordLang）
 *     和组件里的 JSX / 内联样式同样留在原处 —— 有副作用的东西搬进来，
 *     这个文件就再也做不到「在 node 里随 require 随用」。
 *
 * 兼容：PageElementsEditor.tsx 仍然把这里导出的符号原样再导出一次，
 * 所以 CodegenPage / RecordDetail / RecordForm 的 import 路径一个字都不用改
 * （scripts/ 里的用例也是按老路径 import 的）。
 */

// type-only import：esbuild 会整条擦掉，所以下面两个类型不带来任何运行时依赖
import type { SniffBrowser, SniffPhase } from '../../components/SniffPanel';
// 定位方式的合法清单只在 shared/locatorModes.js 有一份（界面下拉也从那里来，单一数据源）
import { LOCATOR_MODES } from '../../../shared/locatorModes';

/**
 * 定位方式。
 *
 * css 是缺省值：老记录的 elements 里没有 mode 字段，一律当 css（不做「/ 开头就是 xpath」那种推断）。
 * 除 css 外都是 Playwright 的语义化定位 / 逃生口，抗 DOM 结构变化，比 CSS 稳。
 *
 * v0.66 加了 raw（整段原生表达式）这个逃生口，这里必须跟着
 * shared/locatorModes.js 的 LOCATOR_MODES 一起扩 —— 漏了就会出现
 * 「下拉能选、类型不认识」的编译错误（这就是外迁前 tsc 报的那三条）。
 */
export type LocatorMode =
  | 'css'
  | 'xpath'
  | 'role'
  | 'label'
  | 'placeholder'
  | 'text'
  | 'alttext'
  | 'title'
  | 'testid'
  | 'raw';

/** 一个页面元素 */
export type PageElement = {
  name: string;
  /** 定位方式，缺省 = 'css' */
  mode?: LocatorMode;
  selector: string;
  desc: string;
};

/** 定位方式兜底：没填 / 认不出的脏值一律 css */
export function normalizeMode(mode: any): LocatorMode {
  const v = String(mode === undefined || mode === null ? '' : mode)
    .trim()
    .toLowerCase();
  return LOCATOR_MODES.indexOf(v) >= 0 ? (v as LocatorMode) : 'css';
}

/**
 * 这个定位值看起来像 XPath 吗？（以 / 或 // 开头）
 *
 * 只用来给一条橙色提示，**绝不自动改**用户的定位方式 ——
 * 提示是建议，改不改由用户自己决定（有人的 CSS 选择器里确实会带奇怪的写法）。
 */
export function looksLikeXPath(selector: any): boolean {
  const s = String(selector === undefined || selector === null ? '' : selector).trim();
  return s.startsWith('/');
}

/**
 * 解析 elements 字段。
 *
 * 兼容两种格式：
 *   1. JSON 数组：[{"name":"usernameInput","selector":"#username","desc":"用户名"}]
 *      （带定位方式时才有 mode 字段，css 是缺省值不写进 JSON）
 *   2. 多行文本（旧格式）：usernameInput = #username
 * 空行和残缺行直接跳过，不报错。
 */
export function parseElements(raw: any): PageElement[] {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return [];

  // 先试 JSON
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) {
        return arr
          .filter((x) => x && typeof x === 'object')
          .map((x) => ({
            name: String(x.name || '').trim(),
            // 老记录没有 mode → css（不推断）
            mode: normalizeMode(x.mode),
            selector: String(x.selector || '').trim(),
            desc: String(x.desc || '').trim()
          }));
      }
    } catch (e) {
      /* 落到文本解析 */
    }
  }

  // 文本格式：每行 "name = selector"（等号也支持中文冒号 / 冒号）
  const out: PageElement[] = [];
  for (const line of s.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    out.push({
      name: t.slice(0, i).trim(),
      mode: 'css',
      selector: t.slice(i + 1).trim(),
      desc: ''
    });
  }
  return out;
}

/** 序列化成 JSON（保存用） */
export function serializeElements(list: PageElement[]): string {
  const clean = list
    .filter((x) => String(x.name || '').trim())
    .map((x) => {
      const mode = normalizeMode(x.mode);
      const row: any = { name: String(x.name).trim() };
      // css 是缺省值：不写进 JSON，老记录和新记录格式保持一致，一眼看不出差别
      if (mode !== 'css') row.mode = mode;
      row.selector = String(x.selector || '').trim();
      row.desc = String(x.desc || '').trim();
      return row;
    });
  if (!clean.length) return '';
  return JSON.stringify(clean);
}

/** 保存前丢掉完全空的行（编辑路径不过滤，保存时才过滤） */
export function dropEmptyElements(raw: any): string {
  return serializeElements(parseElements(raw));
}

/** 一行空白草稿（新增记录时至少给一行可填） */
export function blankRow(): PageElement {
  return { name: '', selector: '', desc: '' };
}

/**
 * 外部 value → 编辑行。
 *
 * 抽成纯函数有两个原因：
 *   1. 组件里要「首次挂载」和「外部值变化」都用它，逻辑只留一份；
 *   2. 可以在 node 里直接单测（这条正是会丢数据的那条路径）。
 *
 * 空值兜底一行空行：新增记录时表格不能是空的。
 */
export function initialRows(value: any): PageElement[] {
  const parsed = parseElements(value);
  return parsed.length ? parsed : [blankRow()];
}

/**
 * 外部 value 要不要回填到表格？
 *
 * 自己 commit 出去的值会被父组件原样传回来（受控组件的回声），
 * 这种回声不能回填，否则刚输入的内容会被旧值冲掉、光标也会跳。
 */
export function shouldAdoptIncoming(incoming: any, lastEmitted: string): boolean {
  const s = String(incoming === undefined || incoming === null ? '' : incoming);
  return s !== lastEmitted;
}

/**
 * 统一返回体 → 面板该处在哪个状态。规则只写这一处（纯函数，好断言）：
 *
 *   ok:false 且浏览器没跑（启动失败：找不到浏览器 / url 不是 http(s)、预览模式不支持）
 *     → 未启动 + message 原文；
 *   ok:false 但浏览器还在跑（比如这一次高亮没成功）
 *     → 保持已就绪 + message 原文；
 *   ok:true 且 running:false（用户把浏览器窗口关了 / 重启了应用）
 *     → 会话已结束，可重新开始；
 *   其余 → 已就绪。
 *
 * 注意这里**不改写 message**：后端说什么就显示什么。
 */
export function settleSniff(res: any, prev: SniffPhase): { phase: SniffPhase; resp: any; error: string } {
  const r = res && typeof res === 'object' ? res : {};
  const failed = r.ok === false;
  const running = !!r.running;
  const message = failed ? String(r.message || '（后端没有给出原因）') : '';

  if (failed) {
    if (running) return { phase: prev === 'starting' ? 'ready' : prev === 'idle' ? 'idle' : 'ready', resp: r, error: message };
    // 起不来就是没起来；高亮阶段回来说「没在跑」说明窗口已经被关了
    return { phase: prev === 'starting' || prev === 'idle' ? 'idle' : 'ended', resp: r, error: message };
  }
  if (!running) return { phase: prev === 'starting' ? 'idle' : 'ended', resp: r, error: '' };
  return { phase: 'ready', resp: r, error: '' };
}

/**
 * 调 sniff:reopen，并把「用哪个浏览器」带上。
 *
 * 入参契约（v0.56）：`{ url, browser }`。但老 preload 的签名是
 * `sniffReopen: (url) => invoke('sniff:reopen', { url })` —— 它会自己再包一层，
 * 传对象进去就变成 `{ url: { url, browser } }`，后端只会回「只支持 http(s)」。
 *
 * 所以：先按新契约传对象；**只有当回包说 url 不合法**时才退回老形态再调一次。
 * 老 preload 收到对象会把 url 变成 '[object Object]'，后端判它不合法 —— 那条回执
 * 说明的是 preload 形态没跟上，不是用户地址写错；退回字符串再调，错的地址照样会被拒。
 *
 * 请求函数由调用方注入（组件里是 api 的统一 request 包装），所以这本身没有副作用，
 * 可以在 node 里直接断言「什么情况下会重试」。
 */
export async function reopenWithBrowser(
  request: (method: string, payload?: any) => Promise<any>,
  url: string,
  browser: SniffBrowser
): Promise<any> {
  const res = await request('sniffReopen', { url, browser });
  if (res && res.ok === false && /http/i.test(String(res.message || ''))) {
    return request('sniffReopen', url);
  }
  return res;
}
