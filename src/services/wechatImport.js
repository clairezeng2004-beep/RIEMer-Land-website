import {
  cleanTitle, fetchAndParseArticle, generateSummary, generateSummaryAI,
  isWechatArticleUrl, wechatArticleKey,
} from './articleService.js';

// 只允许浏览器助手归档 RIEMer Land 的公开文章。手动导入仍可使用其他公众号。
const RIEMER_BIZ = 'MzkwMjcyNzc1MA==';

export function planImports(urls, articles, coversOnly = false) {
  const existing = new Map(articles.map(a => [wechatArticleKey(a.url), a]));
  const seen = new Set();
  return urls.map(url => {
    const key = wechatArticleKey(url);
    const article = existing.get(key);
    let status = 'pending';
    if (seen.has(key)) status = 'dup';
    else if (article?.coverImage || (coversOnly && !article)) status = 'exists';
    seen.add(key);
    return { url, key, status, id: article?.id, title: article?.title || '' };
  });
}

export async function importWechatRow(row, {
  user, articles, prefixes, autoAI, installedAt, addArticle, updateArticle, notify,
}) {
  if (!isWechatArticleUrl(row.url)) throw new Error('不是有效的微信公开文章链接');
  const parsed = await fetchAndParseArticle(row.url);
  const title = cleanTitle(parsed.rawTitle || parsed.title, [...prefixes, parsed.category]) || parsed.title;
  if (installedAt) {
    const biz = new URL(row.url).searchParams.get('__biz');
    if (parsed.biz !== RIEMER_BIZ || (biz && biz !== RIEMER_BIZ)) {
      throw new Error('无法确认是 RIEMer Land 的文章，已停止自动归档');
    }
    if (!parsed.publishedAt) throw new Error('缺少发表时间，已停止自动归档');
    if (parsed.publishedAt < installedAt) return { status: 'old', title };
    // 分享短链和后台长链不一定相同。
    if (row.id == null && articles.some(a => a.date === parsed.date
      && (a.title === title || (a.rawTitle && a.rawTitle === parsed.rawTitle)))) {
      return { status: 'exists', title };
    }
  }

  if (row.id != null) {
    if (!parsed.coverImage) throw new Error(parsed.coverError || '未找到封面');
    const result = await updateArticle(row.id, { coverImage: parsed.coverImage }, user.id,
      { onlyMissingCover: true });
    if (!result.success || result.localOnly) throw new Error(result.error || '封面未保存到云端');
    return { status: 'ok', title: row.title, note: '已补齐封面' };
  }

  let excerpt = parsed.excerpt || generateSummary(parsed.content, 100);
  if (autoAI) {
    try {
      excerpt = await generateSummaryAI(title, parsed.content);
    } catch { /* AI 不可用时保留本地摘要 */ }
  }
  const article = {
    id: `user-${crypto.randomUUID()}`,
    title, rawTitle: parsed.rawTitle, author: parsed.author || 'RIEMer Land',
    coverImage: parsed.coverImage, allowMissingCover: true,
    date: parsed.date, category: parsed.category || '', tags: [], excerpt, outline: [],
    url: row.url, content: parsed.content, archivedBy: user.name || user.nickname || '未知',
    archivedById: user.id, archivedAt: new Date().toISOString(), workItemId: null,
  };
  const saved = await addArticle(article, user.id);
  if (!saved || saved._localOnly || saved._saveFailed) {
    throw new Error(saved?._saveError || '云端未确认保存');
  }
  try {
    notify('article.archive', {
      operator: article.archivedBy, operatorUserId: user.id, title, category: article.category,
    });
  } catch { /* 通知失败不影响归档 */ }
  articles.push(saved);
  return {
    status: 'ok', title, missingCover: !saved.coverImage,
    note: saved.coverImage ? '已归档，含封面' : '已归档，' + (saved.coverError || parsed.coverError || '缺少封面'),
  };
}
