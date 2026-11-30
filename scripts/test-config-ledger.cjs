/*
 * 配置台账（config_outputs，v10）回归
 *
 * 守的是什么：
 *   代码生成页要能「下拉选择已有的配置」，前提是平台自己记得生成过哪些
 *   config.yaml。v10 之前 config:save 只往磁盘写文件、不记账，那个下拉永远是空的。
 *
 * 这一套覆盖：
 *   1. 迁移 v10 / DDL：表建出来了、字段齐、唯一键是 filename 且都是 NOT NULL
 *      （SQLite 里 NULL 互不相等，漏一个 NOT NULL 唯一索引就形同虚设）；
 *   2. upsert：同一 filename 写两次不翻倍，只更新时间；缺元数据时不抹已有值；
 *   3. list：按 updated_at 倒序、能过滤、limit 非法不炸；
 *   4. remove：按 filename / 按 id / 批量 / 空参都能正常返回；
 *   5. 建表兜底：clearLocalData 重建空库之后，config_outputs 表还在地上
 *      （restoreFrom 那条路径同理，靠 store 里同一批 db.run(CONFIG_OUTPUTS_DDL)）；
 *   6. IPC / preload 接线：config:save 落盘成功后才记账、两个只读通道都注册了。
 *
 * 跑法：node scripts/test-config-ledger.cjs（unit 档，只用 os.tmpdir() 里的临时目录）
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const proj = path.join(__dirname, '..');

const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra: cond ? '' : JSON.stringify(extra) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 * 0. 桩：electron.safeStorage
 *
 * store → security → require('electron')。纯 node 里 require('electron')
 * 拿到的是路径字符串，safeStorage 是 undefined，任何加解密调用都会炸。
 * 这里给一个能进能出的最小实现（和 test-data-safety.cjs 同一套桩法）。
 * ------------------------------------------------------------------ */
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return {
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
        decryptString: (b) => {
          const text = b.toString('utf8');
          return text.startsWith('enc:') ? text.slice(4) : text;
        }
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const migrations = require(path.join(proj, 'electron', 'migrations.js'));
const store = require(path.join(proj, 'electron', 'store.js'));

/* ------------------------------------------------------------------ *
 * 1. sql.js 小工具：直接读磁盘上的 data.db，验结构（不经过 store 的封装）
 * ------------------------------------------------------------------ */
let SQL = null;
async function loadSql() {
  if (SQL) return SQL;
  const initSqlJs = require(path.join(proj, 'node_modules', 'sql.js'));
  SQL = await initSqlJs({
    locateFile: (f) => path.join(path.dirname(require.resolve(path.join(proj, 'node_modules', 'sql.js'))), f)
  });
  return SQL;
}

function openFileDb(Sql, file) {
  return new Sql.Database(new Uint8Array(fs.readFileSync(file)));
}

/** 把 db.exec 的结果转成对象数组（空结果 → []） */
function query(Sql, db, sql) {
  const res = db.exec(sql);
  if (!res || !res.length) return [];
  const cols = res[0].columns;
  return res[0].values.map((v) => {
    const row = {};
    cols.forEach((c, i) => {
      row[c] = v[i];
    });
    return row;
  });
}

/* ------------------------------------------------------------------ *
 * 2. 主流程
 * ------------------------------------------------------------------ */
(async () => {
  let dir = '';
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-config-ledger-'));
    const info = await store.init(dir);
    check('store.init：临时库打开成功', !!info && info.dbPath === store.dbPath, info);

    /* ============ 2.1 迁移 v10 / DDL ============ */
    const lastTo = migrations.MIGRATIONS[migrations.MIGRATIONS.length - 1].to;
    check(
      'SCHEMA_VERSION 涨到 v10 以上（当前 ' + migrations.SCHEMA_VERSION + '）',
      Number(migrations.SCHEMA_VERSION) >= 10,
      migrations.SCHEMA_VERSION
    );
    check(
      '有 to:10 的迁移，且只建表不搬数据（run 里只调 CONFIG_OUTPUTS_DDL）',
      migrations.MIGRATIONS.some((m) => m.to === 10 && /CONFIG_OUTPUTS_DDL/.test(String(m.run)) && !/records/i.test(String(m.run))),
      migrations.MIGRATIONS.map((m) => m.to)
    );
    check('配置台账是迁移链末位（to 与 SCHEMA_VERSION 一致）', lastTo === migrations.SCHEMA_VERSION, {
      lastTo,
      version: migrations.SCHEMA_VERSION
    });
    check(
      'CONFIG_OUTPUTS_DDL 已导出且是完整 DDL',
      typeof migrations.CONFIG_OUTPUTS_DDL === 'string' && migrations.CONFIG_OUTPUTS_DDL.length > 100,
      typeof migrations.CONFIG_OUTPUTS_DDL
    );
    check(
      'DDL 里 filename 唯一索引（同名配置不翻倍）',
      /CREATE\s+UNIQUE\s+INDEX[^;]*idx_config_filename[^;]*\(filename\)/i.test(migrations.CONFIG_OUTPUTS_DDL),
      ''
    );
    check(
      'DDL 里 filename 是 NOT NULL（NULL 互不相等，唯一索引会失效）',
      /filename\s+TEXT\s+NOT\s+NULL/i.test(migrations.CONFIG_OUTPUTS_DDL),
      ''
    );

    /* ---------- 磁盘上的真实结构（读 init 刚写出来的 data.db） ---------- */
    const Sql = await loadSql();
    const fdb = openFileDb(Sql, path.join(dir, 'data.db'));
    try {
      const tables = query(Sql, fdb, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'config_outputs'");
      check('建表成功：data.db 里有 config_outputs 表', tables.length === 1, tables);

      const cols = query(Sql, fdb, 'PRAGMA table_info(config_outputs)');
      const names = cols.map((c) => String(c.name));
      check(
        '字段齐且顺序对（id/filename/env_name/language/block_keys/saved_path/created_at/updated_at）',
        names.join(',') === 'id,filename,env_name,language,block_keys,saved_path,created_at,updated_at',
        names
      );
      check('id 是主键', cols.length > 0 && Number(cols[0].pk) === 1, cols[0]);

      // 除 id / created_at / updated_at 外，每一列都必须 NOT NULL（唯一索引才有效）
      const mustNotNull = ['filename', 'env_name', 'language', 'block_keys', 'saved_path'];
      const notNullBad = mustNotNull.filter((n) => {
        const c = cols.find((x) => String(x.name) === n);
        return !c || Number(c.notnull) !== 1;
      });
      check('参与唯一索引的列全部 NOT NULL（' + mustNotNull.join('/') + '）', notNullBad.length === 0, notNullBad);

      const defaultBad = mustNotNull.filter((n) => {
        const c = cols.find((x) => String(x.name) === n);
        return !c || String(c.dflt_value) !== "''";
      });
      // filename 没有 DEFAULT（写入端必须给），其余四列必须是 DEFAULT ''
      const defaultBadExceptFilename = defaultBad.filter((n) => n !== 'filename');
      check('元数据列都有 DEFAULT \'\'（缺元数据时写空串而不是 NULL）', defaultBadExceptFilename.length === 0, defaultBad);

      const idx = query(Sql, fdb, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'config_outputs'");
      const uniq = idx.filter((r) => /UNIQUE/i.test(String(r.sql || '')) && /\(filename\)/i.test(String(r.sql || '')));
      check('磁盘上有 filename 唯一索引', uniq.length >= 1, idx);
    } finally {
      try {
        fdb.close();
      } catch (e) {
        /* 关不掉也不影响断言 */
      }
    }

    /* ============ 2.2 upsert：同 filename 不翻倍 ============ */
    const count = () => store.listConfigOutputs().length;

    const w1 = store.upsertConfigOutputs([
      {
        filename: 'config-test.yaml',
        envName: 'test',
        language: 'java',
        blockKeys: 'env,db,accounts',
        savedPath: 'D:/out/config-test.yaml'
      }
    ]);
    check('upsert 一条：written=1 skipped=0', w1.written === 1 && w1.skipped === 0, w1);
    check('upsert 之后行数 = 1', count() === 1, count());

    const first = store.listConfigOutputs()[0] || {};
    check('字段回读：filename', first.filename === 'config-test.yaml', first.filename);
    check('字段回读：envName', first.envName === 'test', first.envName);
    check('字段回读：language', first.language === 'java', first.language);
    check('字段回读：blockKeys 是逗号串', first.blockKeys === 'env,db,accounts', first.blockKeys);
    check(
      '字段回读：blockKeyList 拆成数组',
      Array.isArray(first.blockKeyList) && first.blockKeyList.join(',') === 'env,db,accounts',
      first.blockKeyList
    );
    check('字段回读：savedPath', first.savedPath === 'D:/out/config-test.yaml', first.savedPath);
    check(
      '字段回读：id / createdAt / updatedAt 都是数字',
      typeof first.id === 'number' && typeof first.createdAt === 'number' && typeof first.updatedAt === 'number',
      first
    );

    await sleep(20);
    const w2 = store.upsertConfigOutputs([
      { filename: 'config-test.yaml', envName: 'uat', language: 'both', blockKeys: ['env', 'db'], savedPath: 'D:/out2/config-test.yaml' }
    ]);
    check('同 filename 再 upsert 一次：written=1（是更新不是新增）', w2.written === 1, w2);
    check('同 filename 写两次不翻倍：行数还是 1', count() === 1, count());
    const second = store.listConfigOutputs()[0] || {};
    check('同名更新：envName 变成 uat', second.envName === 'uat', second.envName);
    check('同名更新：language 变成 both', second.language === 'both', second.language);
    check('同名更新：blockKeys 数组归一化成逗号串', second.blockKeys === 'env,db', second.blockKeys);
    check('同名更新：created_at 不变', second.createdAt === first.createdAt, { before: first.createdAt, after: second.createdAt });
    check('同名更新：updated_at 变大', second.updatedAt > first.updatedAt, { before: first.updatedAt, after: second.updatedAt });

    /* ---------- 缺元数据（只有 filename + saved_path）→ 不抹掉已有值 ---------- */
    await sleep(20);
    store.upsertConfigOutputs([{ filename: 'config-test.yaml', savedPath: 'D:/out3/config-test.yaml' }]);
    const third = store.listConfigOutputs()[0] || {};
    check('缺元数据再保存：不新增行', count() === 1, count());
    check('缺元数据再保存：envName 保留原值 uat', third.envName === 'uat', third.envName);
    check('缺元数据再保存：language 保留原值 both', third.language === 'both', third.language);
    check('缺元数据再保存：savedPath 更新成最新目录', third.savedPath === 'D:/out3/config-test.yaml', third.savedPath);
    check('缺元数据再保存：updated_at 也前进了', third.updatedAt > second.updatedAt, {
      before: second.updatedAt,
      after: third.updatedAt
    });

    /* ---------- 非法 / 空入参不炸 ---------- */
    const bad = store.upsertConfigOutputs([{}, { filename: '' }, null, { filename: '   ' }]);
    check('非法条目全部跳过：written=0 skipped=4', bad.written === 0 && bad.skipped === 4, bad);
    check('非法条目不会往表里写东西', count() === 1, count());
    const empty = store.upsertConfigOutputs([]);
    check('空数组：written=0 skipped=0', empty.written === 0 && empty.skipped === 0, empty);
    const nullIn = store.upsertConfigOutputs(null);
    check('null 入参：不抛，skipped=1', nullIn.written === 0 && nullIn.skipped === 1, nullIn);

    /* ============ 2.3 list 按 updated_at 倒序 / 过滤 / limit ============ */
    store.upsertConfigOutputs([{ filename: 'config-order-a.yaml', envName: 'dev', language: 'python' }]);
    await sleep(20);
    store.upsertConfigOutputs([{ filename: 'config-order-b.yaml', envName: 'dev', language: 'python' }]);
    await sleep(20);
    store.upsertConfigOutputs([{ filename: 'config-order-c.yaml', envName: 'prod', language: 'java' }]);
    check('多条写入后行数 = 4', count() === 4, count());

    const ordered = store.listConfigOutputs().map((r) => r.filename);
    check(
      'list 按 updated_at 倒序（最新在前）',
      ordered.slice(0, 3).join(',') === 'config-order-c.yaml,config-order-b.yaml,config-order-a.yaml',
      ordered
    );
    check(
      'list 的最后一条是最早那条（config-test.yaml）',
      ordered[ordered.length - 1] === 'config-test.yaml',
      ordered
    );
    check('list(limit:2) 只给 2 条', store.listConfigOutputs({ limit: 2 }).length === 2, store.listConfigOutputs({ limit: 2 }).length);
    check(
      'list 过滤 envName=prod 只剩 1 条',
      store.listConfigOutputs({ envName: 'prod' }).length === 1,
      store.listConfigOutputs({ envName: 'prod' })
    );
    check(
      'list 过滤 language=python 剩 2 条',
      store.listConfigOutputs({ language: 'python' }).length === 2,
      store.listConfigOutputs({ language: 'python' })
    );
    check(
      'list 过滤 filename 精确命中 1 条',
      store.listConfigOutputs({ filename: 'config-order-b.yaml' }).length === 1,
      store.listConfigOutputs({ filename: 'config-order-b.yaml' })
    );
    check('list 过滤不存在的东西 → 空数组', store.listConfigOutputs({ envName: 'nope' }).length === 0);
    check('list 入参 null 不炸（当无条件）', store.listConfigOutputs(null).length === 4, store.listConfigOutputs(null).length);
    check(
      'list limit 非法（"abc" / -5）当没有 limit，不炸',
      store.listConfigOutputs({ limit: 'abc' }).length === 4 && store.listConfigOutputs({ limit: -5 }).length === 4,
      { abc: store.listConfigOutputs({ limit: 'abc' }).length, neg: store.listConfigOutputs({ limit: -5 }).length }
    );

    /* ============ 2.4 remove：按 filename / 按 id / 批量 / 空参 ============ */
    const rmName = store.removeConfigOutput('config-order-a.yaml');
    check('按 filename 删：removed=1', rmName.removed === 1, rmName);
    check('按 filename 删之后行数 = 3', count() === 3, count());

    const top = store.listConfigOutputs()[0];
    const rmId = store.removeConfigOutput(top.id);
    check('按 id（数字）删：removed=1', rmId.removed === 1, rmId);
    check('按 id 删掉的是最新那条（config-order-c）', store.listConfigOutputs().every((r) => r.filename !== 'config-order-c.yaml'));
    check('按 id 删之后行数 = 2', count() === 2, count());

    const rmByStrId = store.removeConfigOutput(String(store.listConfigOutputs()[0].id));
    check('按 id（字符串 "12" 这种）也能删', rmByStrId.removed === 1, rmByStrId);
    check('按 id 字符串删之后行数 = 1', count() === 1, count());

    check('删不存在的 filename：removed=0', store.removeConfigOutput('nope.yaml').removed === 0);
    check('删空参（undefined）：removed=0 不抛', store.removeConfigOutput().removed === 0);
    check('删空参（空串）：removed=0 不抛', store.removeConfigOutput('').removed === 0);
    check('删空参（null）：removed=0 不抛', store.removeConfigOutput(null).removed === 0);
    check('删空数组：removed=0', store.removeConfigOutput([]).removed === 0);

    store.upsertConfigOutputs([{ filename: 'config-batch-1.yaml' }, { filename: 'config-batch-2.yaml' }]);
    check('批量删之前行数 = 3', count() === 3, count());
    const rmBatch = store.removeConfigOutput(['config-batch-1.yaml', 'config-batch-2.yaml']);
    check('批量删（数组）：removed=2', rmBatch.removed === 2, rmBatch);
    check('批量删之后只剩最初那条', count() === 1 && store.listConfigOutputs()[0].filename === 'config-test.yaml', store.listConfigOutputs());

    /* ============ 2.5 建表兜底：clearLocalData 重建空库之后表还在 ============ */
    store.clearLocalData();
    check('清库之后 list 不炸（表被重建出来了）', store.listConfigOutputs().length === 0, store.listConfigOutputs());
    const afterClear = store.upsertConfigOutputs([{ filename: 'config-after-clear.yaml', envName: 'test' }]);
    check('清库之后还能写台账（兜底的 db.run(CONFIG_OUTPUTS_DDL) 生效）', afterClear.written === 1, afterClear);
    check('清库之后写进去能读回来', store.listConfigOutputs().length === 1, store.listConfigOutputs());

    /* ============ 2.6 IPC / preload 接线（静态） ============ */
    const ipcSrc = fs.readFileSync(path.join(proj, 'electron', 'ipc', 'ipc-codegen.js'), 'utf8');
    check('ipc 注册了 config:outputs 通道', /handle\('config:outputs'/.test(ipcSrc) && /listConfigOutputs/.test(ipcSrc), '');
    check(
      'ipc 注册了 config:outputs:remove 通道',
      /handle\('config:outputs:remove'/.test(ipcSrc) && /removeConfigOutput/.test(ipcSrc),
      ''
    );

    // 顺序：先落盘 → 再记账 → 最后 return（记账失败不能挡住用户拿文件）
    const posWrite = ipcSrc.indexOf("fs.writeFileSync(full, content, 'utf8')");
    const posLedger = ipcSrc.indexOf('recordConfigSaved(payload, name, full)');
    const posReturn = ipcSrc.indexOf('return { ok: true, file: full, filename: name }');
    check(
      'config:save 是「写盘成功之后、return 之前」记台账',
      posWrite > 0 && posLedger > posWrite && posReturn > posLedger,
      { posWrite, posLedger, posReturn }
    );
    check(
      '记台账包在 try/catch 里（失败只 warn，不让保存失败）',
      /function recordConfigSaved\([\s\S]{0,1500}?catch \(e\)[\s\S]{0,300}?console\.warn/.test(ipcSrc),
      ''
    );

    const preloadSrc = fs.readFileSync(path.join(proj, 'electron', 'preload.js'), 'utf8');
    check(
      'preload 有 configOutputs → config:outputs',
      /configOutputs:\s*\(payload\)\s*=>\s*invoke\('config:outputs'/.test(preloadSrc),
      ''
    );
    check(
      'preload 有 configOutputRemove → config:outputs:remove',
      /configOutputRemove:\s*\(payload\)\s*=>\s*invoke\('config:outputs:remove'/.test(preloadSrc),
      ''
    );
  } catch (e) {
    check('套件执行完（没有未捕获异常）', false, String((e && e.stack) || e));
  } finally {
    try {
      store.close();
    } catch (e) {
      /* 关不掉不影响断言 */
    }
    try {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      /* 临时目录删不掉不算失败（Windows 上偶发被占用） */
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('===== 配置台账（config_outputs）测试 =====');
  for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})();
