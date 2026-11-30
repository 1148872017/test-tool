import React from 'react';

/**
 * 骨架行：列表加载中的占位。
 *
 * 为什么不用裸 <Spin>：
 *   转圈会把整块内容顶掉，加载完再撑开 → 高度跳一下，视觉上「闪」。
 *   骨架行按**真实行高**铺好，加载结束时高度不变，页面不跳。
 *
 * 默认行高 38px：和 antd Table size="middle" 的行高一致，
 * 也接近 .cov-row / .issue-row 的视觉高度，所以列表场景可以直接顶上去。
 *
 * 样式在 styles.css 的 .loading-rows / .loading-row / .loading-bar；
 * 组件只保留两个动态值：行高（CSS 变量）和每行占位块宽度。
 */

/**
 * 骨架屏延迟显示阈值（毫秒）—— **单一事实源**。
 *
 * 为什么要有延迟（v0.73.3）：本地 sql.js 一次查询常常 10ms 内返回，
 * 骨架「出现 → 立刻被数据顶掉」会闪一下；对毫秒级加载显示加载态是负收益。
 *
 * 为什么从 180 提到 400（v0.73.4）：
 *   用户反馈「首次安装 / 首次使用某模块时还是会闪」—— 首次要建库、迁移检查、
 *   第一次 IPC 往返，真实环境比稳态慢得多（preview 实测首次 62~116ms，
 *   真实环境还要叠加 sql.js 读盘 + 解密）。180ms 对首次太短，等于没挡住；
 *   400ms 能覆盖绝大多数首次，而真正慢到 400ms+ 的场景仍然给得出反馈。
 *
 * ⚠️ 三个列表页（集合 / 用例 / 压测）都用这个常量，别再各自写死数字。
 */
export const SKELETON_DELAY_MS = 400;

export interface LoadingRowsProps {
  /** 行数，默认 6 */
  rows?: number;
  /** 每行占位块的宽度（px 或百分比字符串），默认按表格列宽给一组 */
  widths?: (number | string)[];
  /** 行高，默认 38（和表格行一致） */
  rowHeight?: number;
  /** 外层是否要卡片边框；放在已有面板里时传 false */
  bordered?: boolean;
  /** 屏幕阅读器文案 */
  label?: string;
  style?: React.CSSProperties;
}

const DEFAULT_WIDTHS: (number | string)[] = [44, '32%', '26%', '14%'];

export default function LoadingRows({
  rows = 6,
  widths = DEFAULT_WIDTHS,
  rowHeight = 38,
  bordered = true,
  label = '正在加载',
  style
}: LoadingRowsProps) {
  /** 默认 38px 由 styles.css 提供；只有调用方显式改行高时才写内联 */
  const customHeight = rowHeight !== 38 ? { height: rowHeight, minHeight: rowHeight } : undefined;

  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={'loading-rows' + (bordered ? '' : ' is-borderless')}
      style={style}
    >
      {Array.from({ length: Math.max(1, rows) }).map((_, i) => (
        <div key={i} className="loading-row" style={customHeight}>
          {widths.map((w, j) => (
            <div
              key={j}
              className={'loading-bar' + ((i + j) % 3 === 0 ? ' is-alt' : '')}
              style={{ width: w }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}