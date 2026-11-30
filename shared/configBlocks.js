'use strict';
/**
 * 自动化测试「配置积木」定义（纯数据，零依赖）。
 *
 * ============================================================
 * 这是什么
 * ============================================================
 * 生成的 Java/Python 测试代码需要一份外部配置（环境地址、数据库、账号、
 * 浏览器与超时…）。这些值不该硬编码在代码里 —— 换环境就得改代码，
 * 而同一个工程的 test/staging 两套值本来就该并存。
 *
 * 这里是「有哪些配置积木可勾选」的**唯一事实源**：
 *   · UI 按它渲染勾选框和表单；
 *   · configGen 按它决定 YAML 里出现哪些段落；
 *   · 两边都不再各自写一份字段清单（评审报告反复批评的「同一逻辑两份实现」）。
 *
 * ============================================================
 * 为什么密码只出占位符（v0.74.0 的设计支柱）
 * ============================================================
 * 平台里存的密码是 DPAPI 加密的（绑本机账户），而 YAML 要交给测试框架读。
 * 直接把明文写进 YAML 等于：文件一进 git / 一发同事，密码就漏了。
 *
 * 所以 `secret: true` 的字段**永远只生成环境变量占位符** `${XXX}`，
 * 真实值由使用者在自己机器的环境变量（或 CI secrets）里给。
 * 这是行业通行做法，也和本项目「密码不出本机」的底线一致。
 *
 * ============================================================
 * 字段类型
 * ============================================================
 *   text     普通文本
 *   url      地址（生成时不做特殊处理，只用于表单校验提示）
 *   number   数字（YAML 里要输出成数字，不加引号）
 *   bool     true/false（YAML 布尔，不加引号）
 *   secret   密码类 → 只生成 ${ENV_NAME} 占位符
 *   list     每行一项（生成 YAML 数组）
 */

/** 一个字段 */
const FIELD_TYPES = ['text', 'url', 'number', 'bool', 'secret', 'list'];

/**
 * 配置积木清单。
 *
 * 每块积木 = YAML 里的一个顶层段落。
 * `autofill` 声明「这个字段可以从平台已有数据里带出来」，值是来源标识，
 * 由前端负责取数（纯数据层不碰 IPC / store）。
 */
const CONFIG_BLOCKS = [
  {
    key: 'env',
    label: '环境与地址',
    desc: '测试目标的基础地址。生成的代码从这里读，换环境不用改代码。',
    /** 必选：没有 baseUrl 的配置没法跑 */
    required: true,
    fields: [
      {
        key: 'name',
        label: '环境标识',
        type: 'text',
        required: true,
        placeholder: 'test',
        hint: '代码里用这个 key 选环境，如 config.envs.test'
      },
      {
        key: 'baseUrl',
        label: '根地址',
        type: 'url',
        required: true,
        placeholder: 'https://test.example.com',
        hint: '接口测 baseURI、UI 测起点都从这里拼接',
        /**
         * v0.74.2：占满整行。
         *
         * 左栏 420px 分两列后每列只剩 ~190px，
         * 而 https://test.asset.local/admin 这种地址在 190px 里连 placeholder 都显示不全，
         * 填的时候基本看不见自己在输什么。
         */
        wide: true,
        autofill: 'sites.url'
      },
      {
        key: 'apiPrefix',
        label: '接口前缀（可选）',
        type: 'text',
        placeholder: '/api/v1',
        hint: '不填就只用 baseUrl',
        wide: true
      }
    ]
  },
  {
    key: 'db',
    label: '数据库连接',
    desc: '用例里要用 SQL 取数 / 造数时填这块。密码只生成占位符。',
    required: false,
    fields: [
      {
        key: 'driver',
        label: '类型',
        type: 'text',
        placeholder: 'mysql',
        default: 'mysql',
        /**
         * v0.74.4：生成 DB 工具类时靠它选驱动 / 连接串格式。
         * 只支持 mysql / sqlite —— 想要别的（pg/oracle）得自己改生成的类，
         * 注释里会写清楚改哪一行。不做「万能驱动表」：那是养不完的。
         */
        hint: 'mysql 或 sqlite（sqlite 时 host/port 可留空，库名填文件路径）'
      },
      { key: 'host', label: '主机', type: 'text', required: true, placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', type: 'number', required: true, placeholder: '3306' },
      { key: 'database', label: '库名', type: 'text', required: true, placeholder: 'test_order' },
      { key: 'user', label: '用户名', type: 'text', required: true, placeholder: 'root' },
      {
        key: 'password',
        label: '密码',
        type: 'secret',
        envName: 'DB_PASSWORD',
        hint: '只写占位符 ${DB_PASSWORD}，真实值放环境变量'
      },
      {
        key: 'charset',
        label: '字符集',
        type: 'text',
        placeholder: 'utf8mb4',
        default: 'utf8mb4'
      }
    ]
  },
  {
    key: 'login',
    label: '登录页元素',
    desc: '生成登录辅助类要靠它——没有选择器就只能生成空壳。',
    required: false,
    fields: [
      {
        key: 'loginPath',
        label: '登录页路径',
        type: 'text',
        placeholder: '/login',
        default: '/login',
        hint: '拼在 env.baseUrl 后面；如果 baseUrl 本身就是登录页，填 /'
      },
      {
        key: 'userSelector',
        label: '用户名框',
        type: 'text',
        placeholder: '#username',
        /**
         * v0.74.4：这三个选择器是「生成的登录辅助能不能真跑」的唯一前提。
         * 不给就退化成 TODO 空壳 —— 与其猜一个选择器导致跑到一半失败，
         * 不如明确要求填。
         */
        hint: 'CSS 或 Playwright 定位（如 input[name="user"]）'
      },
      {
        key: 'passwordSelector',
        label: '密码框',
        type: 'text',
        placeholder: '#password'
      },
      {
        key: 'submitSelector',
        label: '登录按钮',
        type: 'text',
        placeholder: 'button[type="submit"]'
      },
      {
        key: 'defaultAccount',
        label: '默认账号',
        type: 'text',
        placeholder: '管理员',
        hint: '填「测试账号」块里的用途名，不填则用第一个'
      },
      {
        key: 'successCheck',
        label: '登录成功标志',
        type: 'text',
        placeholder: '等待的 URL 片段或元素选择器',
        hint: '留空则只等页面加载完成'
      }
    ]
  },
  {
    key: 'accounts',
    label: '测试账号',
    desc: '从「网站管理」的账号列表里挑，密码同样只出占位符。',
    required: false,
    fields: [
      {
        key: 'items',
        label: '账号列表',
        type: 'accountRefs',
        hint: '选中的账号会展开成 accounts.<用途>.username / password',
        autofill: 'sites.accounts'
      }
    ]
  },
  {
    key: 'browser',
    label: '浏览器与超时',
    desc: 'UI 自动化的运行参数。Python 侧字段名会转成下划线风格。',
    required: false,
    fields: [
      {
        key: 'name',
        label: '浏览器',
        type: 'text',
        placeholder: 'chromium',
        default: 'chromium',
        hint: 'chromium / firefox / webkit'
      },
      { key: 'headless', label: '无头模式', type: 'bool', default: true },
      { key: 'timeoutMs', label: '默认超时（毫秒）', type: 'number', placeholder: '30000', default: 30000 },
      {
        key: 'slowMo',
        label: '每步间隔（毫秒）',
        type: 'number',
        placeholder: '0',
        default: 0,
        /**
         * v0.74.6：补这个键是**为了消除一处不一致**。
         *
         * 之前基类里 headless / timeoutMs 读配置，唯独 slowMo 走
         * `-DslowMo=500`（理由是「不发明配置里没有的键」）。
         * 结果同一个类的两个参数分居两处：想调慢一点，用户不知道该改文件还是改命令行。
         *
         * 默认 0（不拖慢，CI 友好）；本地想「边调边看」就填 500。
         */
        hint: '0 = 不拖慢（CI 用）；本地调试想要「边调边看」填 500 左右'
      },
      {
        key: 'viewport',
        label: '视口',
        type: 'text',
        placeholder: '1440x900',
        hint: '宽x高；留空用浏览器默认'
      },
      { key: 'retry', label: '失败重试次数', type: 'number', default: 0 }
    ]
  },
  {
    key: 'report',
    label: '报告与日志',
    desc: 'Allure 结果目录、日志级别。对接 CI 时常用。',
    required: false,
    fields: [
      {
        key: 'allureDir',
        label: 'Allure 结果目录',
        type: 'text',
        placeholder: 'allure-results',
        default: 'allure-results'
      },
      { key: 'logLevel', label: '日志级别', type: 'text', placeholder: 'INFO', default: 'INFO' },
      { key: 'screenshotOnFail', label: '失败自动截图', type: 'bool', default: true }
    ]
  },
  {
    key: 'variables',
    label: '自定义变量',
    desc: '前面几块没覆盖到的常量，按 key=value 每行一条。',
    required: false,
    fields: [
      {
        key: 'items',
        label: '变量',
        type: 'list',
        placeholder: 'tenantId=demo\norderPrefix=TT',
        hint: '每行 key=value；值里可以写 ${ENV} 占位符'
      }
    ]
  }
];

/** 按 key 取积木 */
function blockByKey(key) {
  const k = String(key || '').trim();
  return CONFIG_BLOCKS.find((b) => b.key === k) || null;
}

/** 积木里某个字段的定义 */
function fieldOf(blockKey, fieldKey) {
  const b = blockByKey(blockKey);
  if (!b) return null;
  return b.fields.find((f) => f.key === fieldKey) || null;
}

/** 所有 secret 字段需要的环境变量名（生成注释时列出来） */
function secretEnvNames() {
  const out = [];
  for (const b of CONFIG_BLOCKS) {
    for (const f of b.fields) {
      if (f.type === 'secret' && f.envName) out.push(f.envName);
    }
  }
  // 账号是动态展开的，单独说明（见 configGen）
  return out;
}

/** 必选积木的 key 列表 */
function requiredBlockKeys() {
  return CONFIG_BLOCKS.filter((b) => b.required).map((b) => b.key);
}

module.exports = {
  FIELD_TYPES,
  CONFIG_BLOCKS,
  blockByKey,
  fieldOf,
  secretEnvNames,
  requiredBlockKeys
};
