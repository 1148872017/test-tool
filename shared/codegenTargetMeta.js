'use strict';
/**
 * 生成目标**元数据**（零依赖，渲染层可直接 import）。
 *
 * ============================================================
 * 为什么要单独一个文件（这条是踩出来的）
 * ============================================================
 * 同一个「有哪些生成目标」的事实，此前存在于两处：
 *   1. `shared/codegen.js` 的 `TARGETS`（带模板，主进程用）
 *   2. `src/mockApi.ts` 里**手写的一份列表**（浏览器预览用）
 *
 * 为什么 mock 只能手写：`codegen.js` 顶部 `require('ejs')`，ejs 又要 fs/path，
 * esbuild 按 browser 平台打渲染层时会 `Could not resolve "fs"` —— 整包打不出来。
 *
 * 后果是**每次加目标都要记得改两处**：v0.74.1 加两个配置读取器时漏了，
 * v0.74.4 加登录辅助 + DB 工具时又漏了。漏了不会报错，只是预览里看不到新目标
 * （而真实环境正常）—— 最难查的那种不一致。
 *
 * 所以把「元数据」抽到这里：零依赖、纯数据、谁都能 require。
 *   · `codegen.js` 的 TARGETS 用它填 key/label/desc/lang/ext/kind，自己只提供模板
 *   · `mockApi.ts` 直接返回这份数据
 *   · 测试断言「TARGETS 的元数据 === 本文件」—— 有人只改一边就会红
 *
 * 模板（tpl）不能放这里：那些是 EJS 字符串，属于生成器内部实现，
 * 渲染层永远不需要，也没理由把它打进浏览器包。
 */

/**
 * @type {Array<{key:string,label:string,desc:string,lang:'java'|'python',ext:string,kind:'api'|'model'|'page'|'base'}>}
 *
 * kind 的含义（决定它要不要数据源、以及在列表里排哪）：
 *   api   接口测试类（需要接口记录 / OpenAPI）
 *   model 数据模型（需要 JSON / SQL）
 *   page  页面对象（需要页面元素）
 *   base  基类性质 —— **不需要任何数据源**，新建自动化项目时先放这些
 *         （测试基类 / 配置读取器 / 登录辅助 / DB 工具）
 */
const TARGET_META = [
  {
    key: 'java-restassured',
    label: 'Java · REST Assured',
    desc: '接口测试类骨架（TestNG + REST Assured）',
    lang: 'java',
    ext: '.java',
    kind: 'api'
  },
  {
    key: 'pojo-java',
    label: 'Java · POJO（Lombok）',
    desc: '从 JSON 生成实体类',
    lang: 'java',
    ext: '.java',
    kind: 'model'
  },
  {
    key: 'playwright-java',
    label: 'Java · Playwright POM',
    desc: '页面对象类（Page Object Model）',
    lang: 'java',
    ext: '.java',
    kind: 'page'
  },
  {
    key: 'java-playwright-base',
    label: 'Java · Playwright 测试基类',
    desc: '浏览器生命周期 + 每个用例独立上下文（新建自动化项目先要这个）',
    lang: 'java',
    ext: '.java',
    kind: 'base'
  },
  {
    key: 'java-config',
    label: 'Java · 配置读取器',
    desc: '读取 config.yaml 的 Config 类（测试类靠它拿 baseUrl / 账号 / 超时）',
    lang: 'java',
    ext: '.java',
    kind: 'base'
  },
  {
    key: 'java-login-helper',
    label: 'Java · 登录辅助',
    desc: '按 config 里的选择器与账号登录（依赖 Config，同包）',
    lang: 'java',
    ext: '.java',
    kind: 'base'
  },
  {
    key: 'java-db-helper',
    label: 'Java · DB 工具',
    desc: 'query / queryOne / update，连接参数来自 config（支持 mysql / sqlite）',
    lang: 'java',
    ext: '.java',
    kind: 'base'
  },
  {
    key: 'python-pytest',
    label: 'Python · pytest + requests',
    desc: '接口测试类骨架（pytest + requests）',
    lang: 'python',
    ext: '.py',
    kind: 'api'
  },
  {
    key: 'dataclass-python',
    label: 'Python · Pydantic 模型',
    desc: '从 JSON 生成数据模型',
    lang: 'python',
    ext: '.py',
    kind: 'model'
  },
  {
    key: 'playwright-python',
    label: 'Python · Playwright POM',
    desc: '页面对象类（Page Object Model）',
    lang: 'python',
    ext: '.py',
    kind: 'page'
  },
  {
    key: 'python-config',
    label: 'Python · 配置读取器',
    desc: '读取 config.yaml 的 config_loader 模块',
    lang: 'python',
    ext: '.py',
    kind: 'base'
  },
  {
    key: 'python-login-helper',
    label: 'Python · 登录辅助',
    desc: '按 config 里的选择器与账号登录（依赖 config_loader）',
    lang: 'python',
    ext: '.py',
    kind: 'base'
  },
  {
    key: 'python-db-helper',
    label: 'Python · DB 工具',
    desc: 'query / query_one / execute，连接参数来自 config（支持 mysql / sqlite）',
    lang: 'python',
    ext: '.py',
    kind: 'base'
  }
];

/** 按 key 取元数据 */
function targetMetaOf(key) {
  const k = String(key || '').trim();
  return TARGET_META.find((t) => t.key === k) || null;
}

/** 全部 key */
function targetKeys() {
  return TARGET_META.map((t) => t.key);
}

module.exports = { TARGET_META, targetMetaOf, targetKeys };
