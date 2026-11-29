/**
 * 一次性交接槽（slot）—— 页面互跳时「跳转前写、目标页挂载时取走」的最小原语。
 *
 * 为什么要有这个文件（评审报告 §4.6 S1）：
 *   改造前全仓有 2 套机制 × 4 份实现：features/jmx/handoff.ts（带 30s TTL）、
 *   features/allure/handoff.ts（无 TTL 无 clear）、features/flows/handoff.ts（无 TTL
 *   无 clear 无钩子），外加 route 上 openId / openCase / logFor 三个手工清理字段。
 *   四份实现的语义细节各不相同（有的 set(null) 清空、有的不清；有的过期清槽位、
 *   有的过期也留着），新页面要互跳时没有判据，只会写出第五份。
 *   这里把「怎么写、怎么取、什么时候过期、什么时候清」收成一处，
 *   三个 handoff 模块退化成几行薄封装，对外导出的函数名 / 签名全部不变。
 *
 * 为什么用模块级槽位而不是把参数塞进路由：
 *   兄弟页面是「按 route.type 条件渲染」的，跳转只需换 route；为一次跳转往 route
 *   上挂字段，等于以后每个互跳都要给路由加字段（这也是 route.focus 收敛的起因）。
 *
 * 为什么只活在渲染进程内存里：
 *   交接只对「这一次跳转」有意义，不过 IPC、不落盘、刷新即失效才是正确语义。
 *   顺手的好处：mock / 预览环境不需要为它准备任何实现。
 */

/** 槽位契约：set 写、take 取走、peek 看、clear 清。 */
export type Slot<T> = {
  set(v: T): void;
  /** 取走并清空（只生效一次）；超过 TTL 则丢弃并返回 null */
  take(now?: number): T | null;
  /** 只看不取（用于「有交接吗」这类判断）；TTL 过期同样丢弃 */
  peek(): T | null;
  clear(): void;
};

export type SlotOptions = {
  /**
   * 有效期（毫秒）。不传 / 0 / 负数 = 永不过期。
   *
   * 为什么需要 TTL：槽位是「跳转前写、目标页挂载时取」。如果用户点了
   * 「基于这个重新生成」又立刻去做别的事、几分钟后才回到目标页，这份几分钟前
   * 的参数会把刚填好的表单悄悄改掉（看起来像「自己乱填」）。过期就当没发生过。
   */
  ttlMs?: number;
};

/**
 * 造一个槽位。
 *
 * 语义固定为这四条，四个调用点不再各自解释：
 *   1. set(null / undefined) = 清空（调用方想「取消交接」时最自然的写法）；
 *   2. take 一定清空 —— 不管这次取出的是有效值、过期值还是空；
 *   3. 过期值「丢弃 + 清槽位」，绝不返回给调用方；
 *   4. now 早于写入时间（时钟回拨 / 调用方传错）一律按过期处理，
 *      宁可丢一次交接，也不要拿一个年龄算不出来的值去覆盖用户的表单。
 */
export function createSlot<T>(opts: SlotOptions = {}): Slot<T> {
  const ttl = Number(opts && opts.ttlMs);
  const hasTtl = Number.isFinite(ttl) && ttl > 0;

  let value: T | null = null;
  /** 写入时间；0 = 空槽（配合 value === null 一起判断，避免只靠一个字段） */
  let at = 0;

  const expired = (now: number): boolean => {
    if (!hasTtl) return false;
    const age = now - at;
    return !(age >= 0) || age > ttl;
  };

  const clear = (): void => {
    value = null;
    at = 0;
  };

  return {
    set(v: T): void {
      if (v === null || v === undefined) {
        clear();
        return;
      }
      value = v;
      at = Date.now();
    },

    take(now: number = Date.now()): T | null {
      const v = value;
      // 先判过期再清：clear() 会把 at 归零，之后就再也算不出年龄了
      const isExpired = v !== null && expired(now);
      clear();
      return isExpired ? null : v;
    },

    peek(): T | null {
      if (value === null) return null;
      if (expired(Date.now())) {
        clear();
        return null;
      }
      return value;
    },

    clear
  };
}
