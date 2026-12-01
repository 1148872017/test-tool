import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Input, Button, Alert, Tag, Space, Table, Tooltip, Segmented } from 'antd';
import { ImportOutlined, WarningOutlined } from '@ant-design/icons';
import { parseCurlBatch } from '../../shared/curl.js';
import { apiIdentityOf } from '../../shared/apiIdentity';
import { DIALOG_W } from '../dialogWidth';

/**
 * cURL 导入弹窗（v0.74.9 起支持多条）。
 *
 * ============================================================
 * 两种模式，行为不一样（这是有意的）
 * ============================================================
 * 【单条】解析结果**预填表单**，用户还能改字段再保存，最后一步是他自己点的「保存」。
 * 【多条】直接**批量入库**。理由：10 条接口逐条填表没人受得了，
 *        而批量这一路会先列出来让用户勾选 + 看冲突，已经是一次确认了。
 *
 * ============================================================
 * 重复接口怎么处理（v0.74.9）
 * ============================================================
 * 判重按「方法 + 路径」（shared/apiIdentity.js），**不是**按内容指纹。
 * 后者的问题是：同一个接口改了 body 再导入就算「新接口」，库里越积越多。
 *
 * 冲突**不自动覆盖** —— 你手改过的备注、模块归属会被导入文件冲掉，而且没有撤销。
 * 所以每条冲突单独给三个选项，默认「跳过」（最保守）。
 */
type Props = {
  open: boolean;
  onClose: () => void;
  /** 单条：把结果交给外层预填表单（保持老行为） */
  onImport: (parsed: any) => void;
  /** 多条：批量入库。由外层负责落库 + 刷新列表 */
  onImportMany?: (plan: ImportPlan[]) => Promise<void> | void;
};

/** 冲突时用户的选择 */
type ConflictAction = 'skip' | 'overwrite' | 'duplicate';

/** 一条待导入的计划 */
export type ImportPlan = {
  parsed: any;
  /** 'new' = 库里没有；其余是对冲突的处理方式 */
  action: 'new' | ConflictAction;
  /** 冲突时库里那条的 id */
  existingId?: string;
};

const PLACEHOLDER = `curl 'https://api.example.com/v1/user' \\
  -H 'Content-Type: application/json' \\
  -d '{"id":1}'

curl 'https://api.example.com/v1/order' \\
  -X POST -d '{}'`;

/** 冲突处理的三个选项 */
const ACTION_OPTIONS: { value: ConflictAction; label: string; tip: string }[] = [
  { value: 'skip', label: '跳过', tip: '保留库里那条，这次不导入' },
  { value: 'overwrite', label: '覆盖', tip: '用新导入的内容更新库里那条' },
  { value: 'duplicate', label: '都留', tip: '新的另存一条，名称加后缀' }
];

export default function CurlImportModal({ open, onClose, onImport, onImportMany }: Props) {
  const [text, setText] = useState('');
  const [batch, setBatch] = useState<any>(null);
  /** 勾选：默认全选（解析成功的都选上） */
  const [pickedRaw, setPicked] = useState<number[]>([]);
  /** 每条冲突的处理方式：key = item.index */
  const [actions, setActions] = useState<Record<number, ConflictAction>>({});
  /** 冲突查询结果：key = item.index → 库里那条 */
  const [conflicts, setConflicts] = useState<Record<number, any>>({});
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);

  // 打开时清空
  useEffect(() => {
    if (open) {
      setText('');
      setBatch(null);
      setPicked([]);
      setActions({});
      setConflicts({});
    }
  }, [open]);

  // 防抖解析
  useEffect(() => {
    if (!open) return;
    if (!text.trim()) {
      setBatch(null);
      return;
    }
    const timer = setTimeout(() => {
      try {
        const r = parseCurlBatch(text);
        setBatch(r);
        setPicked(r.items.filter((it: any) => it.ok).map((it: any) => it.index));
      } catch (e: any) {
        setBatch({ ok: false, items: [], total: 0, okCount: 0, failCount: 0, message: '解析出错：' + (e && e.message ? e.message : e) });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [text, open]);

  const okItems = useMemo(() => ((batch && batch.items) || []).filter((it: any) => it.ok), [batch]);
  const isMulti = okItems.length > 1;

  // 多条时查冲突（只在解析出多条后跑，单条不需要打扰）
  useEffect(() => {
    if (!open || !isMulti) {
      setConflicts({});
      return;
    }
    let alive = true;
    setChecking(true);
    const items = okItems.map((it: any) => ({
      identity: apiIdentityOf('apis', { method: it.parsed.method, url: it.parsed.url }),
      title: it.parsed.name
    }));
    Promise.resolve((window as any).api?.findApiConflicts?.({ collection: 'apis', items }))
      .then((res: any) => {
        if (!alive) return;
        const map: Record<number, any> = {};
        const list = (res && res.conflicts) || [];
        for (const it of okItems) {
          const idn = apiIdentityOf('apis', { method: it.parsed.method, url: it.parsed.url });
          const hit = list.find((c: any) => c.identity === idn);
          if (hit) map[it.index] = hit.existing;
        }
        setConflicts(map);
        /*
         * 默认「跳过」：覆盖是不可逆的（会冲掉手改的内容），
         * 默认值选风险小的那个，让用户主动去点覆盖。
         */
        const init: Record<number, ConflictAction> = {};
        for (const k of Object.keys(map)) init[Number(k)] = 'skip';
        setActions((prev) => Object.assign({}, init, prev));
      })
      .catch(() => {
        // 查冲突失败不拦导入：退化成「全都当新接口」，用户顶多多一条
        if (alive) setConflicts({});
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [open, isMulti, okItems.length]);

  const conflictCount = Object.keys(conflicts).length;

  const canImport = !!batch && batch.okCount > 0 && pickedRaw.length > 0;

  const doImport = async () => {
    if (!canImport) return;

    /* 单条：保持老行为（预填表单，用户还能改） */
    if (!isMulti) {
      const only = okItems.find((it: any) => it.index === pickedRaw[0]) || okItems[0];
      if (only) {
        onImport(only.parsed);
        onClose();
      }
      return;
    }

    /* 多条：组装计划交给外层批量落库 */
    if (!onImportMany) return;
    const plan: ImportPlan[] = [];
    for (const it of okItems) {
      if (pickedRaw.indexOf(it.index) < 0) continue;
      const hit = conflicts[it.index];
      if (!hit) {
        plan.push({ parsed: it.parsed, action: 'new' });
      } else {
        const act = actions[it.index] || 'skip';
        plan.push({ parsed: it.parsed, action: act, existingId: hit.id });
      }
    }
    if (!plan.length) return;

    setBusy(true);
    try {
      await onImportMany(plan);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const columns = [
    {
      title: '#',
      width: 40,
      render: (_: any, r: any) => <span className="muted">{r.index + 1}</span>
    },
    {
      title: '方法',
      width: 70,
      render: (_: any, r: any) => <Tag color="blue">{r.parsed.method}</Tag>
    },
    {
      title: '地址',
      render: (_: any, r: any) => (
        <Tooltip title={r.parsed.url}>
          <span className="mono ellipsis">{r.parsed.url}</span>
        </Tooltip>
      )
    },
    {
      title: '名称',
      width: 130,
      render: (_: any, r: any) => <span className="ellipsis">{r.parsed.name || '—'}</span>
    },
    {
      title: '重复',
      width: 190,
      render: (_: any, r: any) => {
        const hit = conflicts[r.index];
        if (!hit) return <span className="muted">—</span>;
        return (
          <Space direction="vertical" size={2}>
            <Tooltip title={'库里已有：' + (hit.data?.url || '')}>
              <Tag color="orange">已存在</Tag>
            </Tooltip>
            <Segmented
              size="small"
              value={actions[r.index] || 'skip'}
              onChange={(v) => setActions((prev) => Object.assign({}, prev, { [r.index]: v as ConflictAction }))}
              options={ACTION_OPTIONS.map((o) => ({
                value: o.value,
                label: <span title={o.tip}>{o.label}</span>
              }))}
            />
          </Space>
        );
      }
    }
  ];

  return (
    <Modal
      open={open}
      title="粘贴 cURL 导入"
      onCancel={onClose}
      width={DIALOG_W.lg}
      maskClosable={false}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<ImportOutlined />} disabled={!canImport} loading={busy} onClick={doImport}>
            {isMulti ? `导入 ${pickedRaw.length} 条` : '导入并填写表单'}
          </Button>
        </Space>
      }
    >
      <div className="curl-import">
        <div className="curl-hint">
          从 Chrome DevTools（右键 → Copy as cURL）、Postman（Code → cURL）、Apifox 复制的命令都可以粘贴。
          <b> 支持一次粘多条</b>（连续多行、分号或 && 分隔都行）。
        </div>

        <Input.TextArea
          className="mono"
          rows={isMulti ? 5 : 8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={PLACEHOLDER}
          spellCheck={false}
        />

        {batch && !batch.ok ? (
          <Alert type="error" showIcon style={{ marginTop: 12 }} message="解析失败" description={batch.message} />
        ) : null}

        {/* 多条：列表 + 冲突处理 */}
        {isMulti ? (
          <div style={{ marginTop: 12 }}>
            <div style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                识别出 <b>{batch.total}</b> 条，可用 <b>{batch.okCount}</b> 条
              </span>
              {batch.failCount ? <Tag color="red">{batch.failCount} 条解析失败</Tag> : null}
              {checking ? <span className="muted">正在检查是否重复…</span> : null}
              {!checking && conflictCount ? <Tag color="orange">{conflictCount} 条库里已有</Tag> : null}
            </div>

            <Table
              size="small"
              rowKey="index"
              dataSource={batch.items}
              columns={columns as any}
              pagination={false}
              scroll={{ y: 260 }}
              rowSelection={{
                selectedRowKeys: pickedRaw as any,
                onChange: (keys) => setPicked(keys as number[]),
                getCheckboxProps: (r: any) => ({ disabled: !r.ok })
              }}
              locale={{
                emptyText: '没有可导入的接口'
              }}
            />

            {batch.failCount ? (
              <Alert
                type="warning"
                showIcon
                icon={<WarningOutlined />}
                style={{ marginTop: 10 }}
                message={`有 ${batch.failCount} 条没能解析出来，不会导入`}
                description={
                  <ol className="curl-warn-list">
                    {batch.items
                      .filter((it: any) => !it.ok)
                      .map((it: any) => (
                        <li key={it.index}>
                          第 {it.index + 1} 条：{it.error}
                        </li>
                      ))}
                  </ol>
                }
              />
            ) : null}
          </div>
        ) : null}

        {/* 单条：保持原来的解析预览 */}
        {!isMulti && batch && batch.okCount === 1 ? (
          <div className="curl-preview">
            {(() => {
              const it = okItems[0];
              const parsed = it.parsed;
              const warnings = parsed.warnings || [];
              return (
                <>
                  <div className="curl-preview-title">解析结果</div>
                  <div className="curl-row">
                    <span className="curl-label">方法</span>
                    <Tag color="blue">{parsed.method}</Tag>
                  </div>
                  <div className="curl-row">
                    <span className="curl-label">URL</span>
                    <span className="mono curl-value">{parsed.url || '（未解析出）'}</span>
                  </div>
                  <div className="curl-row">
                    <span className="curl-label">名称</span>
                    <span className="curl-value">{parsed.name || '（未解析出）'}</span>
                  </div>
                  <div className="curl-row">
                    <span className="curl-label">请求头</span>
                    <span className="curl-value">{parsed.headers ? `${parsed.headers.split('\n').length} 个` : '无'}</span>
                  </div>
                  <div className="curl-row">
                    <span className="curl-label">请求体</span>
                    <span className="curl-value">
                      {parsed.body ? (
                        <>
                          <Tag>{parsed.bodyType}</Tag>
                          {parsed.body.length} 字符
                        </>
                      ) : (
                        '无'
                      )}
                    </span>
                  </div>
                  {warnings.length ? (
                    <Alert
                      type="warning"
                      showIcon
                      icon={<WarningOutlined />}
                      style={{ marginTop: 12 }}
                      message={`有 ${warnings.length} 条提示`}
                      description={
                        <ol className="curl-warn-list">
                          {warnings.map((w: any, i: number) => (
                            <li key={i}>{w.text}</li>
                          ))}
                        </ol>
                      }
                    />
                  ) : null}
                </>
              );
            })()}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
