/**
 * 「接口记录」→「代码生成」的一次性交接（评审报告 §4.6 S3 / §2 C3）。
 *
 * 为什么需要它：
 *   数据层（apis 集合）、IPC、以及 CodegenPage 里消费接口的地方全都在，
 *   唯独「拿这条接口去生成代码」要用户手工三步搬运：复制接口 id → 切到代码生成页
 *   → 在几百项的下拉里把它找回来。生成完还回不去（CodegenPage 原本是单向汇）。
 *   这里只补一次点击的距离。
 *
 * 为什么走 createSlot 而不是自己再写一个闭包：
 *   报告点名「一次性交接 2 套机制 × 4 份实现」，新页面互跳没有判据就会写出第五份。
 *   features/handoff/createSlot.ts 是唯一原语，这里只是它的一次薄封装。
 *
 * 为什么 TTL 给 60 秒（比 jmx 的 30 秒长）：
 *   jmx 的交接是「点按钮 → 目标页立刻挂载」，30 秒足够；这条路径用户可能先看一眼
 *   生成的代码、再切回来重新生成，间隔更长。但也不能无限——几分钟前的交接在用户
 *   已经手选了别的接口之后突然生效，看起来就像「页面自己乱改」。
 */

import { useEffect } from 'react';
import { createSlot } from '../handoff/createSlot';

export type CodegenHandoff = {
  /** apis 集合里那条记录的 id */
  apiId: string;
  /** 只用于提示文案（「来自接口：创建订单」），不参与逻辑判断 */
  apiName?: string;
};

const TTL_MS = 60 * 1000;

const slot = createSlot<CodegenHandoff>({ ttlMs: TTL_MS });

/** 跳转前写入（传 null = 取消交接） */
export function setCodegenHandoff(value: CodegenHandoff | null): void {
  if (!value || !value.apiId) {
    slot.clear();
    return;
  }
  slot.set(value);
}

/** 目标页挂载时取走并清空 —— 只生效一次 */
export function takeCodegenHandoff(): CodegenHandoff | null {
  return slot.take();
}

/** 主动清空（例如用户中途取消了这次跳转） */
export function clearCodegenHandoff(): void {
  slot.clear();
}

/**
 * 目标页的「挂载即消费」钩子。
 *
 * 依赖数组故意留空：交接只发生在跳转那一瞬间，之后用户在本页里换接口
 * 不该被这个钩子改回去（和 features/allure/handoff.ts 的 useAllureHandoff 同一取舍）。
 */
export function useCodegenHandoff(onApi: (h: CodegenHandoff) => void): void {
  useEffect(() => {
    const h = takeCodegenHandoff();
    if (h && h.apiId) onApi(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
