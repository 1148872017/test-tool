import React from 'react';
import { SettingOutlined, LockOutlined } from '@ant-design/icons';
import Icon from '../icons';
import { BRAND_ICON } from '../assets/brand';
import { COLLECTIONS, TOOLS } from '../../shared/collections';
import type { OnNavigate } from '../route';

type Props = {
  route: any;
  onNavigate: OnNavigate;
  counts: Record<string, number>;
  onLock: () => void;
  /** 回收站条数（单独传：它不在 counts 里，counts 只统计各集合的未删除记录） */
  trashCount?: number;
};

export default function Sidebar({ route, onNavigate, counts, onLock, trashCount = 0 }: Props) {
  const caseItem = { key: 'cases', name: '测试用例', icon: 'ProfileOutlined', isCase: true };
  const jmxItem = { key: 'jmx', name: '压测脚本', icon: 'DashboardOutlined', isJmx: true };
  const kbItem = { key: 'kb', name: '知识库', icon: 'BookOutlined', isKb: true };
  const notesItem = { key: 'notes', name: '测试笔记', icon: 'FileTextOutlined', isNotes: true };
  /** 回收站：独立一项，挂在「资产」组最后 —— 删掉的东西就在资产里，找回去最顺手 */
  const trashItem = { key: 'trash', name: '回收站', icon: 'DeleteOutlined', isTrash: true };
  /**
   * 侧栏分组：按「测试工作流」排序。
   *
   *   资产   → 网站/账号、接口记录、SQL 片段、测试执行（存什么）
   *   索引   → 测试用例、压测脚本、知识库、测试笔记（读什么）
   *   自动化 → 代码生成、代码调试、代码体检、报告分析（写/跑/查）
   *   辅助   → 测试数据、JSON 工具、工具箱（日常小工具）
   */
  const groups = [
    { label: '资产', items: [...COLLECTIONS.filter((c: any) => c.group === '资产'), trashItem] },
    { label: '索引', items: [caseItem, jmxItem, kbItem, notesItem] },
    {
      label: '自动化',
      items: TOOLS.filter((t: any) => t.group === '自动化').map((t: any) => ({
        key: t.key,
        name: t.name,
        icon: t.icon,
        isTool: true
      }))
    },
    {
      label: '辅助',
      items: TOOLS.filter((t: any) => t.group === '辅助').map((t: any) => ({
        key: t.key,
        name: t.name,
        icon: t.icon,
        isTool: true
      }))
    }
  ];

  const isActive = (item: any) => {
    if (item.isTool) return route.type === 'tool' && route.key === item.key;
    if (item.isCase) return route.type === 'cases';
    if (item.isJmx) return route.type === 'jmx';
    if (item.isKb) return route.type === 'kb';
    if (item.isNotes) return route.type === 'notes';
    if (item.isTrash) return route.type === 'trash';
    return route.type === 'collection' && route.key === item.key;
  };

  const go = (item: any) => {
    if (item.isTool) onNavigate({ type: 'tool', key: item.key });
    else if (item.isCase) onNavigate({ type: 'cases' });
    else if (item.isJmx) onNavigate({ type: 'jmx' });
    else if (item.isKb) onNavigate({ type: 'kb' });
    else if (item.isNotes) onNavigate({ type: 'notes' });
    else if (item.isTrash) onNavigate({ type: 'trash' });
    else onNavigate({ type: 'collection', key: item.key });
  };

  /** 角标数字：回收站自己一份，其他按集合计数 */
  const badgeOf = (item: any) => {
    if (item.isTrash) return Number(trashCount) || 0;
    if (item.isTool || item.isCase || item.isJmx || item.isKb || item.isNotes) return 0;
    return Number(counts[item.key]) || 0;
  };

  /**
   * 导航项键盘处理：Enter / Space 等同点击。
   *
   * 侧栏原来全是 `<div onClick>`，纯键盘用户完全够不到（全 src 0 个 tabIndex）。
   * 这里补最小集：可聚焦 + 语义角色 + 键盘激活，不引入整套 roving tabindex。
   */
  const onItemKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, item: any) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      go(item);
    }
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        {/* 品牌图标：用户提供的立绘（裁成正方形 + 内联 base64） */}
        <div className="brand-mark">
          <img src={BRAND_ICON} alt="" className="brand-mark-img" />
        </div>
        <div className="brand-text">
          <b>测试工作台</b>
          <span>本地 · 加密存储</span>
        </div>
      </div>

      <nav className="nav" aria-label="主导航">
        {groups.map((group) => (
          <div className="nav-group" key={group.label}>
            <div className="nav-group-label">{group.label}</div>
            {group.items.map((item: any) => (
              <div
                key={item.key}
                className={'nav-item' + (isActive(item) ? ' active' : '')}
                role="link"
                tabIndex={0}
                aria-current={isActive(item) ? 'page' : undefined}
                onClick={() => go(item)}
                onKeyDown={(e) => onItemKeyDown(e, item)}
              >
                <span className="nav-icon">
                  <Icon name={item.icon} />
                </span>
                <span className="nav-name">{item.name}</span>
                {badgeOf(item) ? <span className="nav-count">{badgeOf(item)}</span> : null}
              </div>
            ))}
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        {/* 选中态用主题色变量：原来写死 #efecff / #5443d6，换主题后这一颗按钮不变色 */}
        <button
          className="foot-btn"
          onClick={() => onNavigate({ type: 'settings' })}
          style={
            route.type === 'settings'
              ? { background: 'var(--primary-soft)', color: 'var(--primary-text)' }
              : undefined
          }
        >
          <SettingOutlined /> 设置
        </button>
        <button className="foot-btn" onClick={onLock}>
          <LockOutlined /> 锁定
        </button>
      </div>
    </aside>
  );
}