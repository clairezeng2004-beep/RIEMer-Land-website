/* global chrome */
if (location.hash === '#wechat-sync') {
  window.addEventListener('riemer:ready', async () => {
    const job = await chrome.runtime.sendMessage({ type: 'ready' });
    if (!job) return;
    window.addEventListener('riemer:archived', event => {
      chrome.runtime.sendMessage({ type: 'archived', urls: event.detail });
    }, { once: true });
    window.dispatchEvent(new CustomEvent('riemer:published', { detail: job }));
  }, { once: true });
}
