/**
 * 渲染进程 API 入口（保持 20+ 处 `import api from '../api'` 零改动）。
 *
 * 实现在 ./platform/api：那边用 Proxy 惰性取 window.api，
 * 预加载缺失时按方法返回 rejected Promise，而不是在模块顶层抛异常。
 *
 * 这里**不能**再 import ./mockApi：那份内存实现只在 index.preview.tsx 入口安装。
 * esbuild 对带顶层副作用的模块不做摇树，只要 `import './mockApi'` 这条边存在，
 * 整个 mock（含种子账号密码）就会被打进 dist/app.js —— 正是本次要根除的问题。
 *
 * ============================================================================
 * 【这层是渲染层唯一契约源】（评审报告 2026-11-29 §3.6 A5）
 *
 * 同一份 IPC 契约在仓库里有 4 个副本，改一处漏三处就会「真机好、预览炸」：
 *
 *   1. electron/preload.js        —— 方法名 + 通道名（exposeInMainWorld 的键）
 *   2. electron/ipc/*.js          —— 通道的 handler（主进程真正实现）
 *   3. src/mockApi.ts             —— 浏览器预览的内存实现（必须同名同形）
 *   4. src/platform/api.ts + 本文件 —— 渲染层类型（唯一事实源）
 *
 * 规矩（改 IPC 必须走完这三步，顺序别倒）：
 *   ① 改 ./platform/api 里的类型（RendererApi / ListResult / PersistState …）
 *   ② 改本文件的 API_CONTRACT 表（方法名 ↔ 通道名）
 *   ③ 改 src/mockApi.ts，让它返回同样的形状
 * 三步走完再跑 `npx tsc -p tsconfig.preflight.json --noEmit`：
 * mockApi 里有一条编译期断言（`_mockMatchesContract`），字段对不上会当场报错。
 *
 * 为什么不做「一份定义生成四处」：那是架构决策（谁生成、生成物要不要进版本库、
 * 主进程侧是 JS 没有编译期），不在本次修复范围。这里先把**能静态对齐的那一半**
 * 对齐，剩下的靠下方可执行的 `checkApiContract()` 在测试里兜。
 * ============================================================================
 */
export { default, ApiUnavailableError, isApiUnavailableError } from './platform/api';

/**
 * 契约类型统一从实现模块（./platform/api）导出，本文件只转手。
 * `export type` 是必须的：tsconfig 开了 isolatedModules，类型不能走值导出。
 */
export type {
  RecordItem,
  BootInfo,
  ListOptions,
  ListResult,
  SaveInput,
  SaveResult,
  PersistState,
  RunCase,
  JmxSaveResult,
  ApiFailure,
  ApiError,
  RendererApi
} from './platform/api';

/* ========================================================================== *
 * 通道清单：方法名 ↔ IPC 通道名
 * ========================================================================== */

/**
 * 一条契约点：渲染层方法名 + 对应的 IPC 通道名。
 *
 * `method` 必须同时存在于 4 个地方（preload 的键 / mockApi 的键 / 本表 / 类型），
 * `channel` 必须同时存在于 2 个地方（preload 的 invoke 第一参 / ipc/*.js 的 handle 第一参）。
 */
export type ApiContractEntry = {
  /** 渲染层方法名（window.api.xxx） */
  method: string;
  /** IPC 通道名（ipcRenderer.invoke / ipcMain.handle 的第一个参数） */
  channel: string;
  /** 出入参是否已经在 ./platform/api 里**冻结成明确类型**（false = 还是 any） */
  typed: boolean;
};

/**
 * **已冻结**的契约点清单。
 *
 * 只收「这轮评审定死、且四处必须一致」的通道；后面的版本每冻结一个就往下加一条。
 * 加条目时顺手确认：preload 有同名键、ipc 有同名 handler、mockApi 有同名实现 ——
 * 这三件事没有任何工具能替你确认语义（只有名字能靠正则），所以只能走清单。
 *
 * 怎么用（给写测试的那位）：
 *
 *   本文件是 TS，仓库现有测试（scripts/*.cjs）不能直接 require 它。两条可行路：
 *   A. 照 scripts 现有风格，用 esbuild 把 `src/api.ts` + `src/mockApi.ts` 打成临时
 *      .mjs 再 import（先 `globalThis.window = {}` 兜住 mock 的 install），然后用：
 *
 *        const r1 = checkApiContract(surface);              // 方法在不在
 *        const r2 = checkApiContract(surface, channels);    // 通道名对不对
 *        // r1.ok / r2.ok 为 false 时，missingMethods / missingChannels 就是漏的名字
 *
 *   B. 以后若上了 TS 测试运行器，直接 `import { checkApiContract } from '../src/api'`。
 *
 *   两条路的共同点：`surface` 由测试自己取 —— Electron 里是 window.api，
 *   预览里是 `installMockIfNeeded()` 的返回值（它现在会 return 装好的 surface）。
 *
 * 注意：**别在这个文件里 import mockApi**（会把种子数据打进生产包，见文件头的说明）。
 * 测试里自己取 surface：
 *   - Electron：window.api（preload 注入的那个）
 *   - Node 预览：先 `(globalThis as any).window = {}` 再 `installMockIfNeeded()`，
 *     它现在会 **return** 装好的 surface（老调用忽略返回值照常跑）。
 */
export const API_CONTRACT: ApiContractEntry[] = [
  { method: 'records', channel: 'records:list', typed: true },
  { method: 'saveRecord', channel: 'records:save', typed: true },
  { method: 'persistState', channel: 'data:persistState', typed: true },
  { method: 'runsCases', channel: 'runs:cases', typed: true },
  { method: 'jmxgenSave', channel: 'jmxgen:save', typed: true }
];

/** 所有已冻结的方法名（顺序同 API_CONTRACT）。preload / mockApi 的名单必须覆盖它 */
export const API_CONTRACT_KEYS: string[] = API_CONTRACT.map((e) => e.method);

/** 所有已冻结的 IPC 通道名（顺序同 API_CONTRACT） */
export const API_CONTRACT_CHANNELS: string[] = API_CONTRACT.map((e) => e.channel);

/** 自检结果：`ok` 为 false 时，两个 missing 数组里就是漏掉的名字 */
export type ContractCheck = {
  ok: boolean;
  /** surface 上缺的方法（不是函数 / 根本不存在） */
  missingMethods: string[];
  /** 通道表里缺的通道；没传 knownChannels 时恒为空 */
  missingChannels: string[];
  /** 这次实际比对了哪些（出问题时报错文案里带上，省得再翻表） */
  checked: { method: string; channel: string }[];
};

/**
 * 可执行的一致性自检：拿任意一个「类 window.api 的对象」比对 API_CONTRACT。
 *
 * 它只做**存在性**检查（方法是不是函数、通道在不在名单里），不做形参/返回值的
 * 语义检查 —— 那部分靠 ./platform/api 的类型 + mockApi 的编译期断言。
 *
 * 为什么做成纯函数而不是在模块加载时自动跑：
 *   本文件会被打进生产包，加载时跑检查只能把问题打到 console，用户看不见；
 *   交给测试断言才能让 CI 变红。
 *
 * @param surface 待检查对象（window.api / mock 的 surface / 必要时手搓的桩）
 * @param knownChannels 可选的通道名单（从 preload.js / ipc 里抽出来的字符串数组）
 */
export function checkApiContract(surface: any, knownChannels?: string[]): ContractCheck {
  const missingMethods: string[] = [];
  const missingChannels: string[] = [];

  for (const entry of API_CONTRACT) {
    if (!surface || typeof surface[entry.method] !== 'function') missingMethods.push(entry.method);
    if (knownChannels && knownChannels.indexOf(entry.channel) < 0) missingChannels.push(entry.channel);
  }

  return {
    ok: missingMethods.length === 0 && missingChannels.length === 0,
    missingMethods,
    missingChannels,
    checked: API_CONTRACT.map((e) => ({ method: e.method, channel: e.channel }))
  };
}
