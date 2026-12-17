// 仅在扩展自身的隔离环境中共享，网页无法调用。
async function v2tRunJob(request, progress) {
  const deadline = Date.now() + 600000;
  let failures = 0;
  while (Date.now() < deadline) {
    const response = await chrome.runtime.sendMessage(request).catch(err => ({
      error: err.message, retryable: true
    }));
    if (!response?.ok) {
      // ChatGPT 请求可能已经消耗额度，绝不自动重发 POST。查询进度可以重试。
      if (['enhance', 'draft', 'incoming'].includes(request.type) || (response && !response.retryable) || ++failures > 3) {
        throw Error(response?.error || '本机服务没有响应');
      }
    } else {
      failures = 0;
      const { id, status, result, error } = response.job;
      progress?.(status, result);
      if (status === 'error') throw Error(error || '本机处理失败');
      if (status === 'done') return result;
      request = { type: 'poll', id };
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw Error('处理超时，请重试。');
}

