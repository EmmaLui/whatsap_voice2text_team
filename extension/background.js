importScripts('album-worker.js');
// 只做短请求。语音上传一次，后续由聊天页面按任务编号查询。
const SERVER = 'http://127.0.0.1:8765';
const JOB_ID = /^[a-f0-9]{32}$/;
// 先打开插件自带的引导页：本机服务在运行就跳到 ChatGPT 登录页，没运行就说明怎么装
const openSettings = (first = false) =>
  chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html' + (first ? '?first=1' : '')) });
chrome.action.onClicked.addListener(() => openSettings());
// 第一次装好插件：提示连接自己的 ChatGPT 账号
chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') openSettings(true); });

// 只告诉页面「服务在不在、ChatGPT 能不能用」，不传账号名
async function v2tAccount() {
  try {
    const response = await fetch(SERVER + '/account', {
      headers: { 'X-V2T': '1' }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return { service: true, ready: false };
    const account = await response.json();
    const current = (account.profiles || []).find(item => item.id === account.active);
    return { service: true, ready: Boolean(current?.connected && current.sharing && !current.reconnect) };
  } catch {
    return { service: false, ready: false };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.origin !== 'https://web.whatsapp.com') return;
  if (msg?.type === 'settings') {
    openSettings().then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (msg?.type === 'account') {
    v2tAccount().then(reply);
    return true;
  }
  if (!['transcribe', 'enhance', 'draft', 'incoming', 'poll'].includes(msg?.type)) return;
  v2tBackendJob(msg).then(reply, error => reply({ ok: false, error: error.message, retryable: true }));
  return true;
});

async function v2tBackendJob(msg) {
  let url = SERVER + '/jobs';
  const headers = { 'X-V2T': '1' };
  let body;
  if (msg.type === 'transcribe') {
    const data = atob(msg.b64);
    body = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) body[i] = data.charCodeAt(i);
    headers['Content-Type'] = 'application/octet-stream';
  } else if (msg.type === 'incoming') {
    url = SERVER + '/incoming';
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ text: msg.text });
  } else if (msg.type === 'draft') {
    url = SERVER + '/draft';
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ text: msg.text, mode: msg.mode });
  } else if (msg.type === 'enhance') {
    url = SERVER + '/enhance';
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ text: msg.text, lang: msg.lang });
  } else {
    if (typeof msg.id !== 'string' || !JOB_ID.test(msg.id)) return { ok: false, error: '任务编号无效' };
    url += '/' + msg.id;
  }
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', headers, body,
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000)
  });
  const job = await response.json();
  if (!response.ok) return {
    ok: false, error: job.error || 'HTTP ' + response.status,
    retryable: response.status >= 500 || [408, 429].includes(response.status)
  };
  if (typeof job?.id !== 'string' || !JOB_ID.test(job.id) || (msg.type === 'poll' && job.id !== msg.id)) {
    return { ok: false, error: '本机服务返回的任务编号不匹配' };
  }
  if (!['queued', 'working', 'translating', 'done', 'error'].includes(job.status)) {
    return { ok: false, error: '本机服务返回了未知的任务状态' };
  }
  return { ok: true, job };
}
