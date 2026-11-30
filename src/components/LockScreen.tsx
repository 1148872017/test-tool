import React, { useEffect, useState } from 'react';
import { Input, Button, Alert } from 'antd';
import { LockOutlined } from '@ant-design/icons';

/**
 * 解锁回包（和主进程 app:unlock 的形状一一对应）。
 *
 * 为什么不压成 boolean：后端已经把「打错了」和「被锁了」分开了 ——
 *   密码错 → { code:'PIN_WRONG', remaining }       还剩几次机会
 *   锁定中 → { code:'PIN_LOCKED', retryAfterMs }   还要等多少毫秒
 * 压成 true/false 之后锁屏页永远只能说一句「密码不对」，
 * 用户看不到还剩几次、也看不到要等多久，只能瞎试到彻底锁死（越试越久）。
 */
export type UnlockResult = {
  ok: boolean;
  /** 机器可读的错误码：PIN_WRONG / PIN_LOCKED / 其它 */
  code?: string;
  /** 人话文案（后端给的，可以直接显示） */
  message?: string;
  /** PIN_WRONG：还剩几次机会 */
  remaining?: number;
  /** PIN_LOCKED：还要等多少毫秒 */
  retryAfterMs?: number;
};

type Props = {
  hasPin: boolean;
  onUnlock: (pin: string) => Promise<UnlockResult>;
};

export default function LockScreen({ hasPin, onUnlock }: Props) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** PIN_LOCKED 剩余的毫秒：>0 时输入框和按钮都停摆，每秒往下减 */
  const [lockedMs, setLockedMs] = useState(0);

  useEffect(() => {
    if (lockedMs <= 0) return undefined;
    const timer = setTimeout(() => setLockedMs((ms) => (ms > 1000 ? ms - 1000 : 0)), 1000);
    return () => clearTimeout(timer);
  }, [lockedMs]);

  const locked = lockedMs > 0;
  const waitSec = Math.ceil(lockedMs / 1000);

  /**
   * 回包翻成人话。
   * 不带 code 的回包（老后端 / mock）退回原来那句「密码不对」，不制造新文案。
   */
  const explain = (res: UnlockResult): string => {
    if (res.code === 'PIN_LOCKED') {
      return `连续试错太多，请 ${Math.max(1, Math.ceil(Number(res.retryAfterMs || 0) / 1000))} 秒后再试`;
    }
    if (res.code === 'PIN_WRONG') {
      const left = Number(res.remaining);
      if (Number.isFinite(left) && left > 0) return `密码不对，还能再试 ${left} 次`;
      if (Number.isFinite(left) && left === 0) return '密码不对，再错一次就会被锁定';
      return '密码不对';
    }
    return res.message || '密码不对';
  };

  const submit = async () => {
    if (busy || locked) return;
    /*
      只有「设了密码」才要求填密码。
      没设密码时这个按键的语义是「进入」：后端 app:unlock 对空 pin 直接放行
      （`if (!settings.pin) { setLocked(false); return {ok:true} }`），
      原来无条件 `if (!pin) setError('请输入密码')` 是在前端自己给自己设路障。
    */
    if (hasPin && !pin) {
      setError('请输入密码');
      return;
    }
    setBusy(true);
    setError('');
    let res: UnlockResult;
    try {
      res = await onUnlock(pin);
    } catch (e: any) {
      // IPC 抛错也要落地：不能让用户对着一个不动的按钮猜发生了什么
      setBusy(false);
      setError('解锁失败：' + (e && e.message ? e.message : e));
      return;
    }
    setBusy(false);
    if (res && res.ok) return; // 成功：父层已经把锁屏页换掉了
    if (res && res.code === 'PIN_LOCKED') setLockedMs(Number(res.retryAfterMs) || 0);
    setError(explain(res || { ok: false }));
    setPin('');
  };

  /** 锁定倒计时走的是实时值，别让 Alert 停在「已锁定 30 秒」这句过期话上 */
  const errorText = locked ? `连续试错太多，请 ${waitSec} 秒后再试` : error;

  return (
    <div className="lock-screen">
      <div className="lock-card">
        <div className="lock-mark">
          <LockOutlined />
        </div>
        <div style={{ fontSize: 16, fontWeight: 600 }}>测试工作台已锁定</div>
        <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 6, marginBottom: 18 }}>
          {hasPin ? '输入密码继续使用' : '这台机器还没设锁屏密码'}
        </div>

        {errorText ? (
          <Alert type="error" showIcon message={errorText} style={{ marginBottom: 12, textAlign: 'left' }} />
        ) : null}

        {/*
          没设密码时**不渲染密码框**，只给一个「进入」主按钮。
          以前这里副标题写「点击进入」，页面上唯一的控件却是密码框，
          submit 又无条件要求非空 —— 用户点也点不动、也进不去，只能关掉程序重开。
        */}
        {hasPin ? (
          <>
            <Input.Password
              size="large"
              autoFocus
              placeholder="密码"
              value={pin}
              disabled={locked || busy}
              onChange={(e) => setPin(e.target.value)}
              onPressEnter={submit}
              style={{ marginBottom: 12, textAlign: 'center' }}
            />
            <Button type="primary" size="large" block loading={busy} disabled={locked} onClick={submit}>
              {locked ? `${waitSec} 秒后可再试` : '解锁'}
            </Button>
          </>
        ) : (
          <Button type="primary" size="large" block loading={busy} onClick={submit}>
            进入
          </Button>
        )}
      </div>
    </div>
  );
}
