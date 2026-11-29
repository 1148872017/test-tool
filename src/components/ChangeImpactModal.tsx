import React from 'react';
import { Modal, Button, Tag } from 'antd';
import { FileTextOutlined } from '@ant-design/icons';
import { DIALOG_W } from '../dialogWidth';

type Props = {
  data: any;
  open: boolean;
  onClose: () => void;
  onOpenCase?: (filePath: string, caseTitle: string) => void;
};

const fmtTime = (ms: number) => {
  const d = new Date(Number(ms) || 0);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * 可点击容器的键盘通道（Enter / Space 等同点击），和 Sidebar / CasePage 同一套配方。
 *
 * 不换 `<button>`：`.impact-case` 只按 div 写过样式（没有按钮复位），styles.css 也不归本文件改。
 * 换 button 会多出浏览器默认灰底 + 边框；行内复位又会盖掉 `.impact-case:hover` 的背景。
 * 这里只补「能聚焦 + 能用键盘激活」，语义与视觉都不动。
 */
function activateOnEnterSpace(e: React.KeyboardEvent, run: () => void) {
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    // Space 不 preventDefault 会顺手滚动弹窗内容
    e.preventDefault();
    run();
  }
}

/** 变更影响面：接口结构变了 → 哪些已关联的用例可能需要重跑。
 * 只给线索，不当工单：没有关联用例的接口就写「还没挂用例」，不催。
 */
export default function ChangeImpactModal({ data, open, onClose, onOpenCase }: Props) {
  const changed: any[] = (data && data.changed) || [];
  const affected = data && typeof data.affectedCases === 'number' ? data.affectedCases : 0;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={DIALOG_W.md}
      title="接口变了，这些用例可能要重跑"
      footer={[
        <Button key="ok" type="primary" onClick={onClose}>
          知道了
        </Button>
      ]}
    >
      {!changed.length ? (
        <div className="muted">上次同步没有内容变更。</div>
      ) : (
        <>
          <div className="impact-lead">
            {data && data.at ? <span className="muted">{fmtTime(data.at)} 同步后，</span> : null}
            <b>{changed.length}</b> 个接口的内容变了
            {affected ? (
              <>
                ，其中 <b>{affected}</b> 条已关联用例可能需要重跑
              </>
            ) : (
              <>，但这些接口都还没挂用例</>
            )}
          </div>

          <div className="impact-list">
            {changed.map((c: any) => (
              <div className="impact-api" key={c.apiId}>
                <div className="impact-head">
                  <span className="impact-name">{c.name || c.url || '（未命名）'}</span>
                  {c.method ? <Tag bordered={false}>{c.method}</Tag> : null}
                  <span className="impact-url mono" title={c.url}>
                    {c.url}
                  </span>
                </div>
                <div className="change-tags">
                  {(c.changes || []).map((x: any) => (
                    <Tag key={x.kind + (x.detail || '')} bordered={false} className="change-tag" title={x.detail || ''}>
                      {x.label}
                    </Tag>
                  ))}
                </div>
                {c.cases && c.cases.length ? (
                  <div className="impact-cases">
                    {c.cases.map((k: any) => {
                      const openCase = () => {
                        if (onOpenCase) onOpenCase(k.filePath, k.caseTitle);
                        onClose();
                      };
                      return (
                        <div
                          className="impact-case"
                          key={k.filePath + '\u0001' + k.caseTitle}
                          role="button"
                          tabIndex={0}
                          aria-label={`打开用例：${k.caseTitle}`}
                          onClick={openCase}
                          onKeyDown={(e) => activateOnEnterSpace(e, openCase)}
                        >
                          <FileTextOutlined className="impact-case-icon" />
                          <span className="impact-case-title">{k.caseTitle}</span>
                          <span className="impact-case-file muted mono">{k.filePath}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="impact-empty muted">还没挂用例 —— 想管起来就去这条接口的详情里「关联用例」</div>
                )}
              </div>
            ))}
          </div>

          <div className="impact-note muted">
            只比结构：参数、请求体、响应体的增删和类型变化。描述文案改了不算变更（那是噪音）。
          </div>
        </>
      )}
    </Modal>
  );
}