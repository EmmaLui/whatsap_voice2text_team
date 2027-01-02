// 聊天侧栏「档案」的核心：现在显示的是哪位客户，什么时候丢掉晚到的旧结果，未保存的输入归谁。
// 不碰页面，方便单独测试（tests/crm-card.test.js）。
(() => {
  const CHAT = /^\d{5,24}@(c\.us|lid)$/;
  const SHOWN = new Set(['ok', 'offline', 'error']);

  // ask：向扩展后台要「现在打开的聊天 + 它的档案」；后台每次都重新核对 WhatsApp 里打开的是谁。
  // 同一时间只发一个请求；请求期间又有切换，就等它回来后马上再问一次，所以晚到的旧结果最多一闪而过，最终一定是现在这位。
  // token 在换人时加一：保存回来时 token 变了，说明已经换人，不再刷新。
  function createCore({ask, render, now = () => Date.now()}) {
    const core = {chat:'', account:'', token:0, state:'idle', card:null, error:'', drafts:new Map(), busy:false,
      loadedAt:0, open:false};
    let checking = null;
    function check() {
      if (!core.open) return Promise.resolve();
      if (checking) { checking.again = true; return checking.done; }
      const run = {again:false};
      checking = run;
      run.done = (async () => {
        let res;
        try { res = await ask({action:'card'}); } catch { res = {ok:false, state:'offline'}; }
        apply(res);
      })().finally(() => {
        checking = null;
        if (run.again) check();
      });
      return run.done;
    }
    // 复制建议这类动作用：重新核对一遍，并等所有还在路上的核对都回来，看到的一定是现在这位客户的最新内容
    async function latest() {
      await check();
      while (checking) await checking.done;
    }
    function clear(state) {
      core.token++;
      core.chat = '';
      core.card = null;
      core.account = '';
      core.state = state;
    }
    function apply(res) {
      const chat = typeof res?.chat === 'string' && CHAT.test(res.chat) ? res.chat : '';
      if (res?.state === 'reload') {
        clear('reload');
        core.error = res.error || '';
        return render(core);
      }
      if (!SHOWN.has(res?.state) || !chat) {
        // 群聊、广播、没打开聊天、号码对应多个聊天、账号不明：清空，不显示任何客户资料
        if (core.chat || core.state !== res?.state) clear(res?.state || 'offline');
        core.error = '';
        return render(core);
      }
      if (chat !== core.chat) {
        // 换了聊天：先清空旧卡，再显示新的
        clear('idle');
        core.chat = chat;
      }
      if (res.state === 'ok' && res.card?.chat === chat && (!res.account || !res.card.account || res.card.account === res.account)) {
        core.card = res.card;
        core.account = res.account || res.card.account || '';
        core.state = res.card.unknown ? 'unknown' : 'ready';
        core.error = '';
        core.loadedAt = now();
      } else {
        // 连不上本机服务：保留刚才读到的同一位客户的资料，但标明暂时不能保存
        core.state = core.card ? 'stale' : 'offline';
        core.error = res.error || '连不上本机服务。';
      }
      return render(core);
    }
    // 保存：带上这张卡的客户编号和账号；后台会再核对一遍现在打开的还是不是他。离线时不假装保存。
    async function save(kind, body) {
      const chat = core.chat;
      if (!chat || !core.account) return {ok:false, error:'聊天已经切换，没有保存。'};
      if (core.state === 'stale' || core.state === 'offline') return {ok:false, error:'连不上本机服务，没有保存。服务恢复后再点一次。'};
      if (core.busy) return {ok:false, error:'正在保存，请稍等。'};
      const token = core.token;
      core.busy = true;
      try {
        let res;
        try { res = await ask({action:'card-save', chat, account:core.account, kind, body}); } catch { res = null; }
        if (res?.ok && token === core.token) await check();
        return res || {ok:false, error:'没有响应，没有保存。'};
      } finally {
        core.busy = false;
      }
    }
    const draft = (chat, key) => core.drafts.get(chat + '|' + key);
    const setDraft = (chat, key, value) => {
      if (value === undefined || value === null) core.drafts.delete(chat + '|' + key);
      else core.drafts.set(chat + '|' + key, value);
    };
    return Object.assign(core, {check, latest, apply, save, draft, setDraft});
  }
  globalThis.v2tCardCore = {createCore, CHAT};
})();
