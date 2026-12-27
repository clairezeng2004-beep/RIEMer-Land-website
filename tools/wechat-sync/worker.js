/* global chrome */
const destination = 'https://riemerland.com/internal/articles#wechat-sync';
const storage = chrome.storage.local;
const session = chrome.storage.session;

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') await storage.set({ installedAt: Date.now() });
});

async function handle(message, sender) {
  const tabId = sender.tab?.id;
  if (!tabId || sender.frameId !== 0) return;
  const { installedAt, done = [] } = await storage.get(['installedAt', 'done']);
  if (!installedAt) return;
  const { jobs = {} } = await session.get('jobs');
  if (message.type === 'empty' && sender.origin === 'https://mp.weixin.qq.com') {
    await chrome.action.setBadgeText({ text: '?', tabId });
    return;
  }
  if (message.type === 'discover' && sender.origin === 'https://mp.weixin.qq.com') {
    await chrome.action.setBadgeText({ text: null, tabId });
    const busy = new Set([...done, ...Object.values(jobs).flat()]);
    const urls = message.urls.filter(url => !busy.has(url)).slice(0, 20);
    if (!urls.length) return;
    const tab = await chrome.tabs.create({ url: destination, active: false });
    jobs[tab.id] = urls;
    await session.set({ jobs });
    await chrome.action.setBadgeText({ text: '…' });
    return;
  }
  if (message.type === 'closed') {
    if (!jobs[tabId]) return;
    delete jobs[tabId];
    await session.set({ jobs });
    await chrome.action.setBadgeText({ text: '!' });
    return;
  }
  if (sender.origin !== 'https://riemerland.com' || !jobs[tabId]) return;
  if (message.type === 'ready') return { urls: jobs[tabId], installedAt };
  if (message.type === 'archived') {
    const completed = jobs[tabId].filter(url => message.urls.includes(url));
    const allDone = completed.length === jobs[tabId].length;
    await storage.set({ done: [...new Set([...done, ...completed])].slice(-500) });
    delete jobs[tabId];
    await session.set({ jobs });
    await chrome.action.setBadgeText({ text: allDone ? '✓' : '!' });
  }
}

// 同一篇文章可能同时出现在首页和发表记录，串行登记，避免重复开页。
let queue = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  queue = queue.then(() => handle(message, sender)).then(reply, () => reply(null));
  return true;
});
chrome.tabs.onRemoved.addListener(id => {
  queue = queue.then(() => handle({ type: 'closed' }, { tab: { id }, frameId: 0 })).catch(() => {});
});
