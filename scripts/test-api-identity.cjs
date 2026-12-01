'use strict';
/**
 * 接口身份判据测试（v0.74.9）。
 *
 * ============================================================
 * 为什么单独一个套件
 * ============================================================
 * `shared/apiIdentity.js` 决定「两条接口记录算不算同一个」，它同时被三处用到：
 *   · 导入前查冲突（electron/store.findApiConflicts）
 *   · curl 批量导入的界面（先标记哪几条库里已有）
 *   · mockApi（预览模式的同一逻辑）
 *
 * 判错的后果是**数据事故**：判宽了 → 覆盖掉用户手改的记录；
 * 判窄了 → 每次迭代都多一条重复。所以归一化的每条边界都要钉住。
 *
 * 纯 unit 档：只读仓库文件 + 内存运算。
 */
const path = require('path');
const { apiIdentityOf, pathnameOf, methodOf, IDENTITY_COLLECTIONS } = require('../shared/apiIdentity.js');

const results = [];
const check = (name, actual, expect) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expect);
  results.push({ name, ok, extra: ok ? '' : '得到 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expect) });
};

const id = (method, url) => apiIdentityOf('apis', { method, url });

/* ---------- 1. 同一接口的不同写法 ---------- */
const BASE = id('POST', 'https://api.x.com/v1/order');
check('基准：POST + 完整 URL', BASE, 'POST /v1/order');
check('方法小写也认', id('post', 'https://api.x.com/v1/order'), BASE);
check('末尾斜杠不影响', id('POST', 'https://api.x.com/v1/order/'), BASE);
check('带 query 不影响（分页参数不是身份）', id('POST', 'https://api.x.com/v1/order?page=1'), BASE);
check('不同 query 仍是同一个', id('POST', 'https://api.x.com/v1/order?page=2'), BASE);
check('带 hash 不影响', id('POST', 'https://api.x.com/v1/order#top'), BASE);
check('相对地址', id('POST', '/v1/order'), BASE);
check('无前导斜杠', id('POST', 'v1/order'), BASE);
check('重复斜杠', id('POST', 'https://api.x.com//v1//order'), BASE);
check('带端口', id('POST', 'https://api.x.com:8443/v1/order'), BASE);

/* ---------- 2. 不同接口必须区分 ---------- */
check('不同方法', id('GET', 'https://api.x.com/v1/order') === BASE, false);
check('不同路径', id('POST', 'https://api.x.com/v1/user') === BASE, false);
check(
  '路径参数不归一（/order/123 ≠ /order/456）',
  id('POST', 'https://api.x.com/v1/order/123') === id('POST', 'https://api.x.com/v1/order/456'),
  false
);

/* ---------- 3. host 有意不算进身份 ---------- */
/*
 * 测试工具的核心场景是「同一个接口、多个环境」：
 * test.example.com/api/order 和 staging.example.com/api/order 是同一个人。
 * 把 host 算进去，换环境就要重录一遍 —— 那才是真麻烦。
 * 代价是两个不同服务但路径相同的接口会被判成同一个，靠冲突提示里显示完整 URL 让用户判断。
 */
check(
  '不同 host 判成同一个（多环境 = 同一接口，有意为之）',
  id('POST', 'https://staging.example.com/api/order') === id('POST', 'https://test.example.com/api/order'),
  true
);

/* ---------- 4. 判不出身份时返回空串 ---------- */
check('缺方法', id('', 'https://api.x.com/v1/order'), '');
check('缺地址', id('POST', ''), '');
check('只有根路径', id('POST', 'https://api.x.com/'), '');
check('非 apis 集合', apiIdentityOf('pages', { method: 'GET', url: 'https://x.com/a' }), '');
check('data 为 null', apiIdentityOf('apis', null), '');
check('data 为空对象', apiIdentityOf('apis', {}), '');

/* ---------- 5. pathnameOf 细节 ---------- */
check('查询串被丢弃', pathnameOf('https://x.com/a/b?q=1#h'), '/a/b');
check('中文路径解码回原文', pathnameOf('https://x.com/订单/列表'), '/订单/列表');
check('已编码的中文也能归一', pathnameOf('https://x.com/%E8%AE%A2%E5%8D%95'), '/订单');
check('空格编码解码', pathnameOf('https://x.com/a%20b'), '/a b');
check('非法转义不抛异常', typeof pathnameOf('https://x.com/100%'), 'string');
check('根路径不动', pathnameOf('https://x.com/'), '/');
check('空串', pathnameOf(''), '');

/* ---------- 6. methodOf ---------- */
check('大写化', methodOf('post'), 'POST');
check('去空白', methodOf('  GET  '), 'GET');
check('认不出的方法原样保留（大写）', methodOf('custom'), 'CUSTOM');
check('空方法', methodOf(''), '');

/* ---------- 7. 身份集合的边界 ---------- */
check('apis 有身份', IDENTITY_COLLECTIONS.has('apis'), true);
check('pages 没有身份', IDENTITY_COLLECTIONS.has('pages'), false);
check('runs 没有身份', IDENTITY_COLLECTIONS.has('runs'), false);

/* ---------- 汇总 ---------- */
const failed = results.filter((r) => !r.ok);
console.log('===== 接口身份判据测试 =====');
for (const r of results) console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  -> ' + r.extra : ''));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
process.exit(failed.length ? 1 : 0);
