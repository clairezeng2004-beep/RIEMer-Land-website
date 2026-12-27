// Vercel Serverless Function: 代理抓取微信公众号文章内容
// 路径: /api/fetch-article?url=<encoded_url>
import { Buffer } from 'node:buffer';
import { isWechatArticleUrl, parseWechatArticle } from '../src/services/articleService.js';

async function readLimited(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('文件过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function imageType(bytes) {
  const prefix = bytes.subarray(0, 12).toString('hex');
  if (prefix.startsWith('ffd8ff')) return 'image/jpeg';
  if (prefix.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (/^47494638(37|39)61/.test(prefix)) return 'image/gif';
  if (/^52494646.{8}57454250/.test(prefix)) return 'image/webp';
  if (/^.{8}66747970617669(66|73)/.test(prefix)) return 'image/avif';
  return null;
}

// 限制 Base64 响应体大小，图片下载失败时仍保留可归档的正文。
async function fetchCover(covers) {
  if (!covers.length) return { coverError: '微信没有提供封面' };
  for (const url of covers.slice(0, 2)) {
    try {
      const response = await fetch(url, {
        headers: { Referer: 'https://mp.weixin.qq.com/', Accept: 'image/*' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) continue;
      const bytes = await readLimited(response, 2600 * 1024);
      const type = imageType(bytes);
      if (type) return { coverImage: `data:${type};base64,${bytes.toString('base64')}` };
    } catch { /* 尝试下一种微信分享图 */ }
  }
  return { coverError: '封面下载失败或图片过大，可稍后补抓' };
}

export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: '缺少 url 参数' });
  }

  // 仅允许微信公众号链接
  if (!isWechatArticleUrl(url)) {
    return res.status(400).json({ error: '仅支持微信公众号文章链接' });
  }

  try {
    const target = new URL(url);
    target.protocol = 'https:';
    const response = await fetch(target.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      return res.status(422).json({ error: '微信要求跳转或验证，请检查原文链接后重试' });
    }
    if (!response.ok) {
      return res.status(response.status).json({ error: `抓取失败: ${response.status}` });
    }

    const html = (await readLimited(response, 8 * 1024 * 1024)).toString('utf8');
    if (req.query.format === 'article') {
      let parsed;
      try {
        parsed = parseWechatArticle(html);
      } catch (error) {
        return res.status(422).json({ error: error.message });
      }
      const { covers, ...article } = parsed;
      const cover = await fetchCover(covers);
      if (Buffer.byteLength(JSON.stringify(article)) > 750_000) {
        return res.status(413).json({ error: '文章内容过长，请手动归档' });
      }
      return res.status(200).json({ article: { ...article, ...cover } });
    }
    return res.status(200).json({ html });
  } catch (error) {
    return res.status(500).json({ error: `抓取异常: ${error.message}` });
  }
}
