/* 测试用的 electron stub：提供 updater.js 需要的最小接口 */
module.exports = {
  app: {
    getVersion: () => '0.0.1',
    getPath: (name) => {
      const os = require('os');
      const path = require('path');
      if (name === 'temp') return os.tmpdir();
      return path.join(os.tmpdir(), 'test-tool-stub');
    }
  },
  shell: {
    openPath: async () => ''
  },
  // net 在纯 Node 里不可用，测试只验证「调用不崩」，不验证真实网络
  net: {
    request: () => {
      const handlers = {};
      const req = {
        setHeader: () => {},
        on: (ev, fn) => {
          handlers[ev] = fn;
          return req;
        },
        end: () => {
          // 模拟网络错误，让 checkUpdate 走 catch 分支
          setTimeout(() => {
            if (handlers.error) handlers.error(new Error('stub: 无网络'));
          }, 0);
        },
        abort: () => {}
      };
      return req;
    }
  },
  /**
   * v0.73.2：updater 现在会在发请求前调 ensureProxy（走系统代理）。
   * 这里给一个可观测的桩：默认 resolveProxy 报 DIRECT、setProxy 记录调用，
   * 这样测试能断言「Electron 说是直连时，是否补设了注册表里的代理」。
   */
  session: {
    defaultSession: {
      _setProxyCalls: [],
      resolveProxy: async () => 'DIRECT',
      setProxy: async (opt) => {
        module.exports.session.defaultSession._setProxyCalls.push(opt);
      }
    }
  }
};
