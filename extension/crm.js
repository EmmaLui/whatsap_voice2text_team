// 销售工作台：按钮栏加一个「客户」，点开工作台首页（聊天右侧的「档案」在 crm-card.js）。WhatsApp 网页版开着时，每 3 分钟让后台同步一次客户情况。
(() => {
  const ask = action => chrome.runtime.sendMessage({type:'crm', action}).catch(() => null);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'v2tc-open';
  button.textContent = '客户';
  button.title = '销售工作台首页：今天先处理谁、双方约定、报价和沉睡客户（新标签页打开）';
  button.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    ask('board');
  });
  // 放在「图库」后面、「译中 / 接待」开关前面
  let scheduled = false;
  function mount() {
    scheduled = false;
    const bar = document.querySelector('#main .v2td-bar');
    if (!bar) return;
    const anchor = bar.querySelector(':scope > .v2ta-open');
    const first = bar.querySelector(':scope > .v2ti-toggle, :scope > .v2tg-toggle');
    if (anchor) {
      if (anchor.nextElementSibling !== button) anchor.after(button);
    } else if (button.parentNode !== bar) {
      first ? bar.insertBefore(button, first) : bar.append(button);
    }
  }
  new MutationObserver(() => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(mount); }
  }).observe(document.body, {childList:true, subtree:true});
  mount();

  setTimeout(() => ask('sync'), 20000);
  setInterval(() => ask('sync'), 180000);
})();
