/**
 * 「流程模板」→「代码生成」的一次性交接（v0.63）。
 *
 * 场景：用户在「流程模板」里编辑一条流程，只能改名字 / 备注，
 * 想调步骤得自己去「代码生成」页再手动从「载入流程」下拉里找回来。
 * 这里加一个跳转按钮：点一下带着流程 id 跳过去，到那边**自动载入**。
 *
 * 机制说明见 features/handoff/createSlot.ts（评审报告 §4.6 S1：一次性交接原来有
 * 2 套机制 × 4 份实现，现在统一走 createSlot）。
 *
 * 为什么不加 TTL（和 jmx 的 30s 不一样）：
 *   槽里只是「流程 id + 类型」，代码生成页拿到它就去载入那条流程，
 *   不覆盖用户任何手填内容；晚到一会儿的最坏结果只是多载入一次。
 *
 * 注意：只在渲染进程内存里，不过 IPC、不落盘。
 */

import { createSlot } from '../handoff/createSlot';

export type FlowHandoff = {
  /** flows 集合里那条记录的 id */
  id: string;
  /** ui = UI 积木流程；api = 接口积木流程（决定跳到哪个视图） */
  kind: 'ui' | 'api';
  /** 来源提示（只有文案用途） */
  name?: string;
};

/** 待交接的流程槽位（无 TTL；排空即清） */
const slot = createSlot<FlowHandoff>();

/** 跳转前写入（value 为空 / 没有 id 一律当成「取消交接」） */
export function setFlowHandoff(value: FlowHandoff | null): void {
  if (value && value.id) slot.set(value);
  else slot.clear();
}

/** 目标页挂载时取走并清空（只生效一次） */
export function takeFlowHandoff(): FlowHandoff | null {
  return slot.take();
}

/** 主动清空（原来这份实现连 clear 都没有：跳转被取消时只能干等它被消费） */
export function clearFlowHandoff(): void {
  slot.clear();
}
