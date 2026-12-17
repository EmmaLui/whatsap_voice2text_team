// 插件自带的引导页：本机服务在运行就去 ChatGPT 登录页，没运行就说明怎么启动，并每 3 秒再试一次。
'use strict';
const SERVER = 'http://127.0.0.1:8765';
const first = new URLSearchParams(location.search).has('first');
const show = id => {
  for (const name of ['checking', 'first', 'down']) document.getElementById(name).hidden = name !== id;
};
const login = () => location.replace(SERVER + '/settings');

async function healthy() {
  try {
    const response = await fetch(SERVER + '/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    return response.ok && (await response.json()).ok === true;
  } catch {
    return false;
  }
}

async function check() {
  if (await healthy()) {
    if (first) show('first');
    else login();
    return;
  }
  show('down');
  setTimeout(check, 3000);
}

document.getElementById('go').addEventListener('click', login);
document.getElementById('later').addEventListener('click', () => window.close());
check();
