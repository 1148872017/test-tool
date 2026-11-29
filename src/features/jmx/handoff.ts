/**
 * 「压测脚本」→「脚本生成」的一次性参数交接。
 *
 * 机制说明见 features/handoff/createSlot.ts（评审报告 §4.6 S1：一次性交接原来有
 * 2 套机制 × 4 份实现，现在统一走 createSlot，本文件只剩「参数怎么拼」这层业务）。
 *
 * 对外导出保持兼容：clearHandoffs / setJmxHandoff / takeJmxHandoff /
 * plainDomain / plainPort / plainProtocol / buildHandoff 名字和签名都没变
 * （JmxPage、ScriptGenPage 都在 import）。
 */

import { createSlot } from '../handoff/createSlot';

/**
 * 从源 jmx 带过去、用于预填脚本生成表单的参数。
 *
 * 为什么必须有 port：生成器（shared/jmxgen.js:349-350）里 domain 和 port 是
 * **两个独立来源**：`opts.domain || first.domain` 和 `opts.port || first.port`。
 * 只带 domain 时，port 会退回「第一个选中接口的 URL 端口」——
 * 源脚本跑在 8443，重新生成的脚本却打到 8080，看起来生成了、实际打错服务。
 */
export type JmxHandoff = {
  /** 源脚本文件名（只用于提示文案） */
  file: string;
  threads?: number;
  rampUp?: number;
  loops?: number;
  domain?: string;
  /** 源脚本里的端口（字符串：8080 / 8443，空 = 没配） */
  port?: string;
  /** 源脚本里的协议（http / https）；生成器取的是接口 URL 的协议，这里只用来对比提示 */
  protocol?: string;
};

/** 源 jmx 里「域名 / 端口 / 协议」的同一个来源（HTTP 请求默认值，或某个采样器） */
export type JmxSource = { domain?: string; port?: string; protocol?: string };

/**
 * 交接有效期：30 秒（三个 handoff 里只有 jmx 有 TTL，这个差异是刻意的）。
 *
 * 为什么是 jmx 独有：带过去的是一整组表单预填值（线程数 / ramp / 循环 / 域名 / 端口），
 * 目标页会直接盖掉用户手里的输入；allure 带的是「目录」、flows 带的是「流程 id」，
 * 都是目标页要主动打开的东西，晚到一会儿也不会毁掉用户正在编辑的内容。
 *
 * 为什么要有 TTL：用户点了「基于这个重新生成」又立刻切走、几分钟后才回脚本生成页，
 * 这份几分钟前的参数会把刚填好的表单悄悄改掉（看起来像「自己乱填」）。
 * 过期就当没发生过，用户看到的还是自己的表单。
 */
const TTL_MS = 30 * 1000;

const slot = createSlot<JmxHandoff>({ ttlMs: TTL_MS });

/** 主动清空槽位（过期的、或跳转被取消时用） */
export function clearHandoffs(): void {
  slot.clear();
}

/** 跳转前写入 */
export function setJmxHandoff(value: JmxHandoff): void {
  slot.set(value || null);
}

/**
 * 目标页挂载时取出并清空 —— 只能消费一次，避免来回切页面时反复覆盖用户输入。
 * 超过 30 秒的交接直接丢弃（并清槽位），返回 null 让调用方当作「没有交接」处理。
 */
export function takeJmxHandoff(now: number = Date.now()): JmxHandoff | null {
  return slot.take(now);
}

/**
 * 把 ${__P(host,127.0.0.1)} 这种「JMeter 属性占位」还原成默认值。
 * 生成器写域名用的是 ${__P(host,a.com)}，直接塞进表单会让用户以为域名是这个表达式。
 */
export function plainDomain(raw: any): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const m = /^\$\{__P\(\s*[^,]+,\s*([^)]*)\)\}$/.exec(s);
  const value = String(m ? m[1] : s).trim();
  // 还是 ${变量} / ${__P(...)} 说明域名靠运行时变量拼，带过去只会生成一份跑不通的新脚本
  if (value.indexOf('${') >= 0) return '';
  return value;
}

/**
 * 端口：和域名同一套还原规则，但只接受**纯数字**。
 * `${port}` 这种运行时变量还原不出具体值 —— 带一个假的过去比不带更糟。
 */
export function plainPort(raw: any): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const m = /^\$\{__P\(\s*[^,]+,\s*([^)]*)\)\}$/.exec(s);
  const value = String(m ? m[1] : s).trim();
  return /^\d{1,5}$/.test(value) ? value : '';
}

/** 协议只认 http / https（jmx 里就是这两个字面量） */
export function plainProtocol(raw: any): string {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  return s === 'http' || s === 'https' ? s : '';
}

/**
 * 线程数 / rampUp / 循环 / 域名 / 端口 / 协议。
 *
 * 域名、端口、协议**必须来自同一条来源**（extra 传进来的那一条，通常是 HTTP 请求默认值；
 * 默认值没配时 JmxPage 会传第一个采样器）。分开去不同地方找就会拼出
 * 「host 取默认值、port 取采样器」这种混搭 —— 端口打到别的服务上，且很难发现。
 */
export function buildHandoff(file: string, detail: any, extra?: JmxSource): JmxHandoff {
  const groups = detail && Array.isArray(detail.threadGroups) ? detail.threadGroups : [];
  const tg = groups.find((g: any) => g && g.enabled) || groups[0] || {};
  const out: JmxHandoff = { file: String(file || '') };

  const threads = Number(tg.numThreads);
  if (Number.isFinite(threads) && threads > 0) out.threads = threads;

  const rampUp = Number(tg.rampUp);
  if (Number.isFinite(rampUp) && rampUp >= 0) out.rampUp = rampUp;

  // loops = -1 是「按持续时长跑」，不能填进「循环次数」（表单最小值是 1）
  const loops = Number(tg.loops);
  if (Number.isFinite(loops) && loops > 0) out.loops = loops;

  // 候选来源：调用方指定的那条 → 各个采样器（老行为：从采样器兜底找域名）
  const candidates: JmxSource[] = [];
  if (extra) candidates.push(extra);
  const samplers = detail && Array.isArray(detail.samplers) ? detail.samplers : [];
  for (const s of samplers) if (s) candidates.push(s);

  for (const c of candidates) {
    const domain = plainDomain(c.domain);
    if (!domain) continue;
    out.domain = domain;
    const port = plainPort(c.port);
    if (port) out.port = port;
    const protocol = plainProtocol(c.protocol);
    if (protocol) out.protocol = protocol;
    break;
  }

  return out;
}
