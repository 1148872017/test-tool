import React from 'react';

/**
 * 页头：标题 / 描述 / 计数 / 右上动作。
 *
 * 为什么要有这个组件（评审 U1 + I1）：
 *   改造前 20 个顶层页面并存 3 套页头骨架 —— 「自动化」整组 5 个页面**根本没有标题**，
 *   根节点直接是工具条；另外 15 个页面里一半写 `.page-head`、一半走 PageShell 的 `.pg-head`。
 *   同一批页面来回点，标题忽有忽无，x / y 还各自差几像素（U6）。
 *
 * 为什么类名照抄 `.page-head`，不新造一套：
 *   styles.css:504 起，`.pg-head, .page-head` 已经共用同一组规则（44px 基准高、
 *   同样的 padding / gap）。再起一个类名等于又把这条分支开回来 —— 这次要收的就是它。
 *
 * 为什么标题用 `<h1>`（无障碍）：
 *   改造前全项目 `pages/` 下一个 `h1` / `h2` 都没有，读屏用户没法按标题跳转。
 *   但 `<h1>` 自带 UA 的 `margin: .67em 0`，而 `.page-head` 是 min-height 44px 的 flex 盒 ——
 *   不压掉这层外边距，标题会被往下推约 15px、页头被撑到 51px，
 *   正好把 U6「切页时画面抖」重新造出来。所以这里只补一条行内 `margin: 0`。
 *
 *   为什么**不**照搬 `font-size: inherit` / `font-weight: inherit`：
 *   `font-size` / `font-weight` / `line-height` 已由 `.page-title` 定死（作者样式永远压过
 *   UA 默认值），本来就不受 h1 影响；反过来，行内的 `font-size: inherit` 会**压掉**
 *   `.page-title` 的 `var(--fs-lg)`，标题从 15px 掉回正文 13px。行内样式只补真正缺的那一项。
 *
 * 为什么 count 收 ReactNode 而不是 number：
 *   单位各不相同（条 / 个文件 / 项规则），组件不替调用方决定「条」这个字。
 *   样式复用 `.pg-count`（小字、--text-3），和 PageShell 的计数视觉一致。
 */
export interface PageHeaderProps {
  /** 页面标题：常规传 shared/collections.js 里 TOOLS 那条的 name（单一事实源） */
  title: React.ReactNode;
  /** 一行说明：同样建议读 TOOLS 的 desc */
  desc?: React.ReactNode;
  /** 标题右侧计数（自带单位，例如「12 条」）；undefined / null 不占位 */
  count?: React.ReactNode;
  /** 页头右上角动作（按钮组），可空 */
  actions?: React.ReactNode;
}

export default function PageHeader({ title, desc, count, actions }: PageHeaderProps) {
  return (
    <div className="page-head">
      <div>
        {/* 行内 margin:0 是 h1 语义的代价，删了就会多出 UA 的 .67em 上下边距（见文件头注释） */}
        <h1 className="page-title" style={{ margin: 0 }}>
          {title}
          {count != null ? <span className="pg-count">{count}</span> : null}
        </h1>
        {desc ? <div className="page-desc">{desc}</div> : null}
      </div>
      {actions ? <div className="page-head-right">{actions}</div> : null}
    </div>
  );
}
