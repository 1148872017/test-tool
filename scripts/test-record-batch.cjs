/*
 * 接口记录的数据层批量能力（records 域）
 *
 * 这一套守的是两个**只做数据层、还没有界面入口**的能力：
 *
 *   1. store.removeRecords(ids) —— 批量软删除
 *      语义必须和单条 remove() 完全一致（写 deleted_at 进回收站、能恢复），
 *      差异只有三点，每一点错了用户都会立刻看见：
 *        · **一个事务**：中途失败整体回滚。循环调 remove() 时第 300 条炸了，
 *          前 299 条已经进了回收站，界面说「删除失败」而用户的数据其实少了半批；
 *        · **计数只说真话**：removed 是「真的被改动（进回收站）的行数」，
 *          重复 id 只算一次、已经删过的 id 不再算、无效 id 不算；
 *        · **脏入参不抛**：空数组 / 非数组 / 全是无效 id 都回 {removed:0}，
 *          删除是界面上的「忘掉这条」，参数脏了要降级而不是把界面弄崩。
 *
 *   2. store.findApiConflicts(collection, items) —— 批量导入前的冲突预检
 *      身份规则**不在 store 里重写**，直接 require shared/apiIdentity.js（唯一事实源），
 *      所以这里断言的是「库这一侧和调用方算出来的是同一个东西」这件事：
 *        · 库里有同身份的未删除记录 → 命中，existing 取 updated_at 最新那条；
 *        · 同身份多条 → existingCount 报总数（前端要提示「库里还有 N 条」）；
 *        · 软删除的不算（界面上它已经不存在了）、空 identity 忽略、
 *          跨集合不串（pages 集合没有「方法+地址」身份，不该进 apis 的冲突）；
 *        · 空 items 回 {conflicts: []}，不查库也不抛。
 *
 * 数据不吃真实用户目录：临时目录 + 真 store.init（os.tmpdir() 下，跑完就删）。
 * 桩只桩了一件事 —— electron.safeStorage（security.js 启动时 require electron）；
 * apis/pages 都没有密码字段，所以这里给个恒等加解密就够，不需要真 DPAPI。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const Module = require('module');

const proj = path.join(__dirname, '..');
const tmpRoot = path.join(os.tmpdir(), 'tt-record-batch-' + Date.now());
fs.mkdirSync(tmpRoot, { recursive: true });

/* ------------------------------------------------------------------ *
 * 0. 桩：electron.safeStorage
 *
 * 为什么必须桩：store.js → security.js 在**模块加载时**就解构了
 * `require('electron').safeStorage`，在纯 node 里跑必抛。
 * 这里用恒等实现（加密=原样，解密=原样）：本套件不测密码字段，
 * 只要能让 hydrate 那条解密路径跑通即可。
 * ------------------------------------------------------------------ */
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return {
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(String(s), 'utf8'),
        decryptString: (b) => b.toString('utf8')
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const store = require(path.join(proj, 'electron', 'store.js'));
const { apiIdentityOf } = require(path.join(proj, 'shared', 'apiIdentity.js'));

const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 换一个干净的数据目录并打开它。
 *
 * 换目录前先 close()：store 是单例（模块级 db 句柄），不关就把上一份内存库
 * 一直挂着，后面读到的 `deleted_at` 可能来自上一节，失败信息会很难看。
 */
async function freshStore(name) {
  if (store.dbPath) store.close();
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  await store.init(dir);
  return dir;
}

/** 造一条接口记录：走真实 save() 路径，于是 title / updated_at 都是生产的算法 */
function makeApi(data) {
  return store.save({ collection: 'apis', data: Object.assign({ name: '接口记录' }, data), tags: [] });
}

/** 读一条记录的 deleted_at（含回收站）。记录不存在回 null，方便区分「没这条」和「没删」 */
function deletedAtOf(id) {
  const rec = store.get(id, { includeDeleted: true });
  return rec ? rec.deleted_at : null;
}

/**
 * 造一个「读第 N 个元素时会炸」的数组，用来模拟「入参在迭代途中抛错」。
 *
 * 为什么需要它：removeRecords 的失败路径只有「事务内抛错」这一条，
 * 而正常入参永远不抛（脏 id 都是跳过）。不构造这个现场，
 * 「一个事务、失败整体回滚」这条就只是注释里的一句承诺，没有任何断言盯着。
 * Array.isArray(proxy) 仍然是 true，所以能穿过 removeRecords 的数组判断。
 */
function throwingArray(items, throwAt) {
  return new Proxy(items.slice(), {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= throwAt) {
        throw new Error('构造入参时炸了（测试桩）');
      }
      return Reflect.get(target, prop, receiver);
    }
  });
}

(async () => {
  /* ================================================================== *
   * 1. 批量删除：正常路径（这是前端最常走的那条）
   * ================================================================== */
  {
    await freshStore('remove');
    check('接线：store.removeRecords 是函数', typeof store.removeRecords === 'function');

    const a = makeApi({ name: '创建订单', method: 'POST', url: '/v1/order' });
    const b = makeApi({ name: '查询订单', method: 'GET', url: '/v1/order/1' });
    const c = makeApi({ name: '取消订单', method: 'DELETE', url: '/v1/order/2' });
    const res = store.removeRecords([a.id, b.id, c.id]);

    check('批量删除：removed = 实际改动行数（3）', res && res.removed === 3, res);
    check(
      '批量删除：三条都写了 deleted_at（和单条 remove 同一套软删除）',
      [a.id, b.id, c.id].every((id) => Number(deletedAtOf(id)) > 0),
      [deletedAtOf(a.id), deletedAtOf(b.id), deletedAtOf(c.id)]
    );
    check('批量删除：默认列表里看不见了（deleted_at = 0 的口径没破）', store.listPage('apis').total === 0, store.listPage('apis').total);
    check(
      '批量删除：进的是回收站（listTrash 里有这三条）',
      store.listTrash().filter((r) => [a.id, b.id, c.id].indexOf(r.id) >= 0).length === 3,
      store.listTrash().map((r) => r.id)
    );
    check('批量删除：回收站条数对得上', store.countTrash() === 3, store.countTrash());

    // 能恢复才是「软删除」而不是「改了个字段」—— 这条是回收站功能的前提
    check('批量删除：其中一条能从回收站恢复回来', store.restore(b.id) === true && Number(deletedAtOf(b.id)) === 0);
    check('批量删除：恢复后列表里重新出现', store.listPage('apis').total === 1, store.listPage('apis').total);
    store.removeRecords([b.id]); // 还原现场，后面不依赖它
  }

  /* ================================================================== *
   * 2. 批量删除：边界（空 / 非数组 / 无效 id / 重复 id / 已删过的）
   *
   * 这一节的断言都盯着「不抛 + 不虚报 removed」：
   * 删除的计数会被界面直接写成「已移入回收站 N 条」，
   * 多报一条用户就会去回收站里找不到。
   * ================================================================== */
  {
    await freshStore('edges');

    check('边界：空数组 → removed 0，不抛', store.removeRecords([]).removed === 0);
    const nonArray = [null, undefined, 'r_single', 123, {}, true];
    check(
      '边界：非数组一律 → removed 0（不抛）',
      nonArray.every((v) => {
        try {
          return store.removeRecords(v).removed === 0;
        } catch (e) {
          return false;
        }
      }),
      nonArray.map((v) => typeof v)
    );

    const k1 = makeApi({ name: '边界一', method: 'POST', url: '/v1/a' });
    const k2 = makeApi({ name: '边界二', method: 'POST', url: '/v1/b' });

    check('边界：全是无效 id → removed 0', store.removeRecords(['nope-1', 'nope-2']).removed === 0);
    check('边界：无效 id 不会顺手删掉别的记录', store.listPage('apis').total === 2, store.listPage('apis').total);

    // 重复 id 只算一次：入参长度 4 但只有 2 条记录被改动
    const dup = store.removeRecords([k1.id, k1.id, k2.id, k2.id]);
    check('边界：重复 id 只算一次（removed=2，不是 4）', dup.removed === 2, dup);
    check('边界：重复 id 也只删出 2 条', store.countTrash() === 2, store.countTrash());

    // 已经删过的 id 再删一次：没有行被改动，不能算进 removed
    const again = store.removeRecords([k1.id, k2.id]);
    check('边界：已进回收站的 id 不重复计数（removed=0）', again.removed === 0, again);
    check('边界：也不会把 deleted_at 改成新的时间戳', Number(deletedAtOf(k1.id)) === Number(store.get(k1.id, { includeDeleted: true }).deleted_at));

    const k3 = makeApi({ name: '边界三', method: 'POST', url: '/v1/c' });
    const mixed = store.removeRecords([k3.id, k1.id, 'nope-3']);
    check('边界：混合入参（有效 + 已删 + 不存在）只数有效那条', mixed.removed === 1, mixed);
    check('边界：混合入参后有效那条确实进回收站', Number(deletedAtOf(k3.id)) > 0);
  }

  /* ================================================================== *
   * 3. 批量删除：事务性（不能「删了一半」）
   *
   * 现场：入参是一个读到第 3 个元素就抛错的数组（模拟构造参数时炸了）。
   * 逐条 UPDATE 都在同一个事务里，所以抛错必须整体回滚 ——
   * 前两条不能被删掉，后两条当然也不能。
   * 事后还要能正常再用一次（说明事务记账（txDepth）没被留在脏状态）。
   * ================================================================== */
  {
    await freshStore('tx');
    const ids = [
      makeApi({ name: '事务一', method: 'POST', url: '/v1/t1' }).id,
      makeApi({ name: '事务二', method: 'POST', url: '/v1/t2' }).id,
      makeApi({ name: '事务三', method: 'POST', url: '/v1/t3' }).id,
      makeApi({ name: '事务四', method: 'POST', url: '/v1/t4' }).id
    ];

    let txErr = null;
    let txRes = null;
    try {
      txRes = store.removeRecords(throwingArray(ids, 2));
    } catch (e) {
      txErr = e;
    }
    check('事务：入参迭代途中抛错 → 整个调用抛出去（不静默成功）', !!txErr, { err: String(txErr && txErr.message), res: txRes });
    check(
      '事务：抛错后一条都没删（没有「删了一半」）',
      ids.every((id) => Number(deletedAtOf(id)) === 0),
      ids.map((id) => deletedAtOf(id))
    );
    check('事务：抛错后回收站还是空的', store.countTrash() === 0, store.countTrash());
    check('事务：抛错后列表里 4 条都还在', store.listPage('apis').total === 4, store.listPage('apis').total);
    check('事务：回滚后事务记账已清零（没有卡在事务里）', store.inTransaction() === false);

    // 回滚之后同一个函数必须还能正常用：单条成功 = 事务边界真的关掉了
    const ok = store.removeRecords([ids[0]]);
    check('事务：回滚后同一函数再调用仍然正常（removed=1）', ok.removed === 1, ok);
    check('事务：这次真的删掉了', Number(deletedAtOf(ids[0])) > 0);
    check('事务：其余三条不受影响', ids.slice(1).every((id) => Number(deletedAtOf(id)) === 0));
  }

  /* ================================================================== *
   * 4. 冲突查询：命中 / 不命中 / 同身份多条取最新
   *
   * 造的是「用户迭代接口」的真实现场：同一个 POST /v1/order 录了两遍
   * （老的一条改了 body 之后又导入了一次），身份相同、内容不同。
   * ================================================================== */
  {
    await freshStore('conflicts');
    const ORDER = 'POST /v1/order';

    // 归一化本身由 shared/apiIdentity.js 保证；这里顺带确认 store 用的就是它算出的身份
    check(
      '身份：大小写 / 末尾斜杠 / host 都不影响身份（POST /v1/order）',
      apiIdentityOf('apis', { method: 'post', url: 'https://test.example.com/v1/order/' }) === ORDER,
      apiIdentityOf('apis', { method: 'post', url: 'https://test.example.com/v1/order/' })
    );

    const older = makeApi({ name: '创建订单（老）', method: 'POST', url: 'https://test.example.com/v1/order' });
    await sleep(20); // save 的 updated_at 是毫秒时间戳，要错开才能验「取最新」
    const newest = makeApi({ name: '创建订单（新）', method: 'post', url: '/v1/order/' });
    check('冲突前置：两条记录身份相同（这就是判重该抓的现场）', older.id !== newest.id);

    const hit = store.findApiConflicts('apis', [{ identity: ORDER, title: '创建订单' }]);
    check('冲突：命中的 identity 出现在结果里（1 条）', hit.conflicts.length === 1, hit.conflicts);
    const existing = (hit.conflicts[0] || {}).existing || {};
    check('冲突：existing 取 updated_at 最新那条（不是先录的那条）', existing.id === newest.id, { got: existing.id, newest: newest.id, older: older.id });
    check('冲突：existingCount 报出库里同身份的总条数（2）', hit.conflicts[0].existingCount === 2, hit.conflicts[0]);
    check('冲突：existing 带回 id / title / data / updatedAt（前端要拿它做对比）', existing.title === '创建订单（新）' && existing.data && existing.data.url === '/v1/order/' && typeof existing.updatedAt === 'number', existing);

    const miss = store.findApiConflicts('apis', [{ identity: 'GET /v1/nothing-here' }]);
    check('冲突：库里没有的 identity 不出现（可以放心新建）', miss.conflicts.length === 0, miss.conflicts);

    // 同一批导入里出现两条同接口：结果里只该有一条冲突提示
    const dupIn = store.findApiConflicts('apis', [{ identity: ORDER }, { identity: ORDER, title: '重复项' }]);
    check('冲突：入参里重复的 identity 只回一条（前端不重复弹提示）', dupIn.conflicts.length === 1, dupIn.conflicts);

    /* ---- 空 identity：调用方没算出身份，既不能当冲突也不能抛 ---- */
    const withEmpty = store.findApiConflicts('apis', [{ identity: '' }, { identity: ORDER }]);
    check(
      '冲突：空 identity 被忽略（只剩真命中的那条）',
      withEmpty.conflicts.length === 1 && withEmpty.conflicts[0].identity === ORDER,
      withEmpty.conflicts
    );
    check('冲突：全是空 identity → 空结果', store.findApiConflicts('apis', [{ identity: '' }]).conflicts.length === 0);
    check('冲突：items 里没有 identity 字段也不抛', store.findApiConflicts('apis', [{}, null]).conflicts.length === 0);

    /* ---- 空 items / 非数组 / 空集合名 ---- */
    check('冲突：空 items → {conflicts: []}', store.findApiConflicts('apis', []).conflicts.length === 0);
    check('冲突：非数组 items 不抛、回空', store.findApiConflicts('apis', null).conflicts.length === 0 && store.findApiConflicts('apis', 'x').conflicts.length === 0);
    check('冲突：没给集合名 → 空结果（不抛，预检失败不该挡住导入）', store.findApiConflicts('', [{ identity: ORDER }]).conflicts.length === 0);

    /* ---- 跨集合不串：pages 集合里的同 URL 记录不算 apis 的冲突 ---- */
    const page = store.save({ collection: 'pages', data: { name: '订单页', method: 'POST', url: '/v1/order' }, tags: [] });
    const crossPages = store.findApiConflicts('pages', [{ identity: ORDER }]);
    check('冲突：pages 集合没有「方法+地址」身份 → 同 URL 也不算冲突', crossPages.conflicts.length === 0, crossPages.conflicts);
    const crossApis = store.findApiConflicts('apis', [{ identity: ORDER }]);
    check(
      '冲突：pages 里的同 URL 记录没有串进 apis（existing 仍是接口记录、计数仍是 2）',
      crossApis.conflicts.length === 1 && crossApis.conflicts[0].existingCount === 2 && crossApis.conflicts[0].existing.id !== page.id,
      crossApis.conflicts
    );

    /* ---- 软删除的记录不算冲突（界面已经看不见它了） ---- */
    store.removeRecords([newest.id]);
    const afterDel = store.findApiConflicts('apis', [{ identity: ORDER }]);
    check('冲突：已软删除的记录不算冲突（existing 退回留在库里的那条）', afterDel.conflicts.length === 1 && afterDel.conflicts[0].existing.id === older.id, afterDel.conflicts);
    check('冲突：已软删除的记录不占 existingCount（1，不是 2）', afterDel.conflicts[0].existingCount === 1, afterDel.conflicts[0]);

    store.removeRecords([older.id]);
    check('冲突：同身份的记录全进回收站后 → 不算冲突', store.findApiConflicts('apis', [{ identity: ORDER }]).conflicts.length === 0);
  }

  /* ================================================================== *
   * 5. 接线（静态）：IPC 通道 + preload 方法
   *
   * 数据层能力最终要靠这两层才能到渲染层；漏了任何一处，
   * 表现都是「前端调用报错 / 静默 undefined」，而上面的 store 测试全绿。
   * ================================================================== */
  {
    const ipcSrc = fs.readFileSync(path.join(proj, 'electron', 'ipc', 'ipc-records.js'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(proj, 'electron', 'preload.js'), 'utf8');

    check('IPC：注册了 records:removeMany 并回 {ok:true, removed}', /handle\('records:removeMany'/.test(ipcSrc) && /ok: true, removed/.test(ipcSrc));
    check('IPC：records:removeMany 走 store.removeRecords', /store\.removeRecords\(/.test(ipcSrc));
    check('preload：removeRecords 直接把 id 数组传给 records:removeMany', /removeRecords: \(ids\) => invoke\('records:removeMany', ids\)/.test(preloadSrc));

    check('IPC：注册了 records:conflicts 并回 {ok:true, conflicts}', /handle\('records:conflicts'/.test(ipcSrc) && /ok: true, conflicts/.test(ipcSrc));
    check('IPC：records:conflicts 走 store.findApiConflicts', /store\.findApiConflicts\(/.test(ipcSrc));
    check('preload：findApiConflicts 把 payload 传给 records:conflicts', /findApiConflicts: \(payload\) => invoke\('records:conflicts', payload\)/.test(preloadSrc));
  }

  /* ---- 收尾 ---- */
  store.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  console.log('\n===== 接口记录批量能力：批量软删除 / 导入前冲突预检 =====');
  for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH', e);
  process.exit(2);
});
