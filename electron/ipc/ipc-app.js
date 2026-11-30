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
 * PIN 试错节流（M4；v0.74.7 收成三个通道共用的一处）。
 *
 * 原来这套规则只挂在 app:unlock 上：4 位 PIN 只有 1 万种，
 * 而 pin:set / pin:clear 校验的是**同一个 PIN**，又都在 pin: 前缀白名单里
 * （锁定态也调得动）—— 脚本换个通道就能把 1 万种试完，节流等于没做。
 * 现在 app:unlock / pin:set / pin:clear 三个入口都过 verifyPinGuarded：
 *   · 连续失败 5 次 → 锁定 30 秒（再失败翻倍，上限 5 分钟）；
 *   · **只有真的验过且不对**才记账（没填密码不是猜密码，不计）；
 *   · 任何一次成功（解锁 / 改密 / 清密）→ 计数清零；
 *   · 锁定期间**不再做哈希校验**（省得不该花的 CPU，也让暴力试变慢）。
 *
 * 错误文案只说「密码不对」，不透露「差第几位」这类信息
 * —— 后者等于把搜索空间从 10^4 变成 4×10^3。
 */
const PIN_MAX_FAILS = 5;
const PIN_LOCK_BASE_MS = 30000;
const PIN_LOCK_MAX_MS = 5 * 60 * 1000;
let pinGuard = { fails: 0, lockedUntil: 0, lockMs: PIN_LOCK_BASE_MS };

/** 还在锁定窗口里就回一个能直接给界面的失败包；没锁定回 null */
function pinLockedFail(now) {
  if (pinGuard.lockedUntil <= now) return null;
  const retryAfterMs = pinGuard.lockedUntil - now;
  return fail('PIN_LOCKED', '尝试次数太多，请 ' + Math.ceil(retryAfterMs / 1000) + ' 秒后再试', {
    hasPin: true,
    retryAfterMs,
    remaining: 0
  });
}

/** 记一次「验过但不对」：够了就锁定，越试越久（30s → 60s → 120s，上限 5 分钟） */
function pinFail(code, message, now) {
  pinGuard.fails += 1;
  if (pinGuard.fails >= PIN_MAX_FAILS) {
    const over = pinGuard.fails - PIN_MAX_FAILS;
    const lockMs = Math.min(PIN_LOCK_MAX_MS, PIN_LOCK_BASE_MS * Math.pow(2, Math.max(0, over)));
    pinGuard.lockedUntil = now + lockMs;
    pinGuard.lockMs = lockMs;
    return fail('PIN_LOCKED', message + '。连续试错太多，已锁定 ' + Math.round(lockMs / 1000) + ' 秒', {
      hasPin: true,
      retryAfterMs: lockMs,
      remaining: 0
    });
  }
  return fail(code, message, { hasPin: true, remaining: PIN_MAX_FAILS - pinGuard.fails });
}

/** 清零节流计数（成功解锁 / 改密 / 清密都调用） */
function resetPinGuard() {
  pinGuard = { fails: 0, lockedUntil: 0, lockMs: PIN_LOCK_BASE_MS };
}

/**
 * 「验一次 PIN」的唯一入口：锁定检查 / 失败记账 / 成功清零三步都在这里，
 * 三个通道只管决定「验哪个 pin、密码不对时说什么」。
 *
 * @param {unknown} pin 用户给的密码
 * @param {{salt: string, hash: string}} stored 库里存的 PIN
 * @param {string} wrongCode 密码不对时的 code（各通道语义不同：PIN_WRONG / PIN_OLD_WRONG）
 * @param {string} wrongMessage 密码不对时的中文
 * @returns {Promise<null | {ok: false, code: string, message: string}>} null = 验过了
 */
async function verifyPinGuarded(pin, stored, wrongCode, wrongMessage) {
  const now = Date.now();
  const locked = pinLockedFail(now);
  if (locked) return locked;
  // security.verifyPin 是异步的（M4：scrypt 不再卡主线程），必须 await
  if (await security.verifyPin(pin, stored.salt, stored.hash)) {
    resetPinGuard();
    return null;
  }
  return pinFail(wrongCode, wrongMessage, now);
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
    persistState: store.getPersistState(),
    /**
     * 库体积 + 各集合条数（设置页「数据与备份」显示「当前库 12.4 MB / 1,203 条」）。
     *
     * 为什么放在 app:info 而不是单开一条通道：设置页本来就要调它（版本/目录/备份都在这），
     * 多带一个轻量字段比多一条通道便宜。stats 本身是 O(1) 的（PRAGMA + COUNT(*)），
     * 不是「导出整库量体积」那种自伤操作 —— 那正是要防的。
     */
    dbStats: store.dbStats()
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
      resetPinGuard();
      return { ok: true, hasPin: false };
    }

    // 锁定检查 / 失败记账 / 成功清零：全在 verifyPinGuarded 里，别再各写一份
    const bad = await verifyPinGuarded(pin, settings.pin, 'PIN_WRONG', '密码不对');
    if (bad) return bad;
    setLocked(false);
    return { ok: true, hasPin: true };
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
      /**
       * 改密码时验的也是这个 PIN，所以必须走同一个节流：
       * 不记账的话「用 pin:set 反复试原密码」就是一条不用等的枚举通道。
       */
      const bad = await verifyPinGuarded(old, settings.pin, 'PIN_OLD_WRONG', '原密码不对');
      if (bad) return bad;
    }
    // hashPin 也是异步的（scrypt 不下沉到主线程）
    settings.pin = await security.hashPin(pin);
    saveSettings();
    setLocked(false);
    // 合法改密 → 之前的试错计数清零
    resetPinGuard();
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
      resetPinGuard();
      return { ok: true, hasPin: false };
    }
    if (!pin.trim()) return fail('PIN_REQUIRED', '请输入当前密码', { hasPin: true });
    /**
     * 清密码同样在验这个 PIN —— 也走同一个节流。
     * 这是原来最省事的一条枚举通道：锁定态能调、试错还不记账。
     */
    const bad = await verifyPinGuarded(pin, settings.pin, 'PIN_WRONG', '密码不对');
    if (bad) return bad;
    settings.pin = null;
    saveSettings();
    resetPinGuard();
    return { ok: true, hasPin: false };
  }));
}

module.exports = { register };
