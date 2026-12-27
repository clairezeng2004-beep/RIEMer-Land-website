/* global chrome */
// 只读取已发表区域显示的原文链接，移除所有后台参数、跟踪信息和片段。
function publicLink(raw) {
  try {
    const url = new URL(raw, 'https://mp.weixin.qq.com/');
    if (!/^https?:$/.test(url.protocol) || url.host !== 'mp.weixin.qq.com'
      || url.searchParams.has('tempkey') || url.searchParams.has('preview')) return null;
    if (/^\/s\/[\w-]+$/.test(url.pathname)) {
      return 'https://mp.weixin.qq.com' + url.pathname;
    }
    const params = url.searchParams;
    if (url.pathname !== '/s' || params.get('__biz') !== 'MzkwMjcyNzc1MA=='
      || !/^\d+$/.test(params.get('mid')) || !/^\d+$/.test(params.get('idx'))
      || !/^[a-f0-9]{32}$/i.test(params.get('sn'))) return null;
    const clean = new URL('https://mp.weixin.qq.com/s');
    for (const key of ['__biz', 'mid', 'idx', 'sn']) clean.searchParams.set(key, params.get(key));
    return clean.href;
  } catch {
    return null;
  }
}

let previous = '';
function scan() {
  const urls = new Set();
  const selector = 'a[href], [data-link], [data-url], [data-clipboard-text]';
  for (const node of document.querySelectorAll(selector)) {
    if (!node.getClientRects().length) continue;
    if (!node.closest('[class*="weui-desktop-publish"], [class*="publish_record"], [class*="publish-list"]')
      && !node.querySelector('.weui-desktop-publish__cover__title')) continue;
    for (const raw of [node.href, node.dataset.link, node.dataset.url, node.dataset.clipboardText]) {
      if (!raw) continue;
      const link = publicLink(raw);
      if (link) urls.add(link);
    }
    if (urls.size >= 20) break;
  }
  const next = [...urls].slice(0, 20);
  if (!next.length || previous === next.join()) return;
  previous = next.join();
  chrome.runtime.sendMessage({ type: 'discover', urls: next });
}

let timer;
new MutationObserver(() => {
  clearTimeout(timer);
  timer = setTimeout(scan, 750);
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-link', 'data-url'] });
scan();

// 后台改版或登录过期时，让操作者知道并没有找到可同步的原文。
setTimeout(() => {
  if (!previous) chrome.runtime.sendMessage({ type: 'empty' });
}, 8000);
