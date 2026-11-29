'use strict';
/**
 * ipc-app.js —— 应用生命周期 / 锁屏 / PIN 域的 IPC。
 * 从 main.js 搬迁而来，通道名/参数/返回值与搬迁前完全一致。
 *
 * 锁状态（locked）和设置对象（settings）都活在 main.js 里，
 * 这里只通过 deps 的取值/赋值函数访问，不自己缓存。
 */
const security = require('../security');
const { TOOLS } = require('../../shared/collections');
/**
 * D9 的错误序列化工具从 ipc-records 来（那边是这套约定的唯一实体）。
 * 不再在这里抄一份 —— 「同一件事两处实现」正是评审报告点名的那类毛病。
 */
const { ipcWrap, fail } = require('./ipc-records');

/**
 * 解锁失败节流（M4）。
 *
 * 原来的 app:unlock 可以无限次试：4 位 PIN 只有 1 万种，脚本一秒试几百次。
 * 现在的规则：
 *   · 连续失败 5 次 → 锁定 30 秒（再失败翻倍，上限 5 分钟）；
 *   · 任何一次成功解锁 / 改密码 / 清密码 → 计数清零；
 *   · 锁定期间**不再做哈希校验**（省得不该花的 CPU，也让暴力试变慢）。
 *
 * 错误文案只说「密码不对」，不透露「差第几位」这类信息
 * —— 后者等于把搜索空间从 10^4 变成 4×10^3。
 */
const UNLOCK_MAX_FAILS = 5;
const UNLOCK_LOCK_BASE_MS = 30000;
const UNLOCK_LOCK_MAX_MS = 5 * 60 * 1000;
let unlockGuard = { fails: 0, lockedUntil: 0, lockMs: UNLOCK_LOCK_BASE_MS };

/** 清零节流计数（成功解锁 / 改密 / 清密都调用） */
function resetUnlockGuard() {
  unlockGuard = { fails: 0, lockedUntil: 0, lockMs: UNLOCK_LOCK_BASE_MS };
}

function register(deps) {
  const { handle, app, store, path, getSettings, saveSettings, setLocked, isLocked, publicSettings, detectJmeter } = deps;

  handle('app:init', async () => {
    // 启动时探一次 JMeter，探到就落盘，设置页才看得见
    try {
      detectJmeter();
    } catch (e) {
      /* 探测失败不影响启动 */
    }
    return {
      locked: isLocked(),
      settings: publicSettings(),
      version: app.getVersion(),
      dataDir: path.dirname(store.dbPath),
      encryptionAvailable: security.available(),
      tools: TOOLS
    };
  });

  handle('app:info', async () => ({
    version: app.getVersion(),
    schemaVersion: store.schemaVersion(),
    dataDir: path.dirname(store.dbPath),
    dbPath: store.dbPath,
    backupDir: store.backupDir,
    encryptionAvailable: security.available(),
    backups: store.listBackups(),
    // D2：写盘状态也在这里带一份，界面首屏就能判断「上次是不是没写成功」
    persistState: store.getPersistState()
  }));

  handle('app:lock', async () => {
    setLocked(true);
    return true;
  });

  /**
   * 解锁（M4）。
   *
   * 返回：
   *   成功  { ok:true, hasPin:true }
   *   密码错 { ok:false, code:'PIN_WRONG', message:'密码不对', hasPin:true, remaining }
   *   锁定中 { ok:false, code:'PIN_LOCKED', message, hasPin:true, retryAfterMs }
   * code 让界面能区分「打错了」和「被锁了」，不用读中文。
   */
  handle('app:unlock', ipcWrap(async (e, { pin } = {}) => {
    const settings = getSettings();
    if (!settings.pin) {
      setLocked(false);
      resetUnlockGuard();
      return { ok: true, hasPin: false };
    }

    const now = Date.now();
    if (unlockGuard.lockedUntil > now) {
      const retryAfterMs = unlockGuard.lockedUntil - now;
      return fail('PIN_LOCKED', '尝试次数太多，请 ' + Math.ceil(retryAfterMs / 1000) + ' 秒后再试', {
        hasPin: true,
        retryAfterMs,
        remaining: 0
      });
    }

    // security.verifyPin 现在是异步的（M4：scrypt 不再卡主线程），必须 await
    const ok = await security.verifyPin(pin, settings.pin.salt, settings.pin.hash);
    if (ok) {
      resetUnlockGuard();
      setLocked(false);
      return { ok: true, hasPin: true };
    }

    unlockGuard.fails += 1;
    if (unlockGuard.fails >= UNLOCK_MAX_FAILS) {
      // 越试越久：30s → 60s → 120s … 上限 5 分钟
      const over = unlockGuard.fails - UNLOCK_MAX_FAILS;
      const lockMs = Math.min(UNLOCK_LOCK_MAX_MS, UNLOCK_LOCK_BASE_MS * Math.pow(2, Math.max(0, over)));
      unlockGuard.lockedUntil = now + lockMs;
      unlockGuard.lockMs = lockMs;
      return fail('PIN_LOCKED', '密码不对。连续试错太多，已锁定 ' + Math.round(lockMs / 1000) + ' 秒', {
        hasPin: true,
        retryAfterMs: lockMs,
        remaining: 0
      });
    }
    return fail('PIN_WRONG', '密码不对', {
      hasPin: true,
      remaining: UNLOCK_MAX_FAILS - unlockGuard.fails
    });
  }));

  handle('pin:set', ipcWrap(async (e, { oldPin, pin } = {}) => {
    if (!pin || String(pin).length < 4) return fail('PIN_TOO_SHORT', '密码至少 4 位', { hasPin: !!getSettings().pin });
    const settings = getSettings();
    if (settings.pin) {
      /**
       * 已有密码时必须验原密码。
       *
       * 空值和「填错了」分开报：前端原来把 oldPin 复用给「移除」按钮，
       * 用户看到的就是一句笼统的「原密码不对」，根本不知道是框没填还是密码记错。
       */
      const old = String(oldPin === undefined || oldPin === null ? '' : oldPin);
      if (!old.trim()) return fail('PIN_OLD_REQUIRED', '请输入原密码', { hasPin: true });
      const ok = await security.verifyPin(old, settings.pin.salt, settings.pin.hash);
      if (!ok) return fail('PIN_OLD_WRONG', '原密码不对', { hasPin: true });
    }
    // hashPin 也是异步的（scrypt 不下沉到主线程）
    settings.pin = await security.hashPin(pin);
    saveSettings();
    setLocked(false);
    // 合法改密 → 之前的试错计数清零
    resetUnlockGuard();
    return { ok: true, hasPin: true };
  }));

  /**
   * 清除锁屏密码。
   *
   * 后端兜底（v0.43.1）：
   *   - 没有密码时直接成功（幂等）——「本来就没密码」不该报错；
   *   - 有密码时必须验证。前端老实现拿 oldPin（设置完就被清空）来调这个通道，
   *     于是「设置密码 → 移除密码」必然报「密码不对」，用户以为密码坏了；
   *   - 空值和填错分开报，前端才能给出「请输入当前密码」而不是「密码不对」。
   */
  handle('pin:clear', ipcWrap(async (e, payload) => {
    const settings = getSettings();
    // 兼容两种调用：{ pin } 对象（preload 的正常形态）和直接传字符串
    const raw = payload && typeof payload === 'object' ? payload.pin : payload;
    const pin = String(raw === undefined || raw === null ? '' : raw);

    if (!settings.pin) {
      resetUnlockGuard();
      return { ok: true, hasPin: false };
    }
    if (!pin.trim()) return fail('PIN_REQUIRED', '请输入当前密码', { hasPin: true });
    if (!(await security.verifyPin(pin, settings.pin.salt, settings.pin.hash))) {
      return fail('PIN_WRONG', '密码不对', { hasPin: true });
    }
    settings.pin = null;
    saveSettings();
    resetUnlockGuard();
    return { ok: true, hasPin: false };
  }));
}

module.exports = { register };
