import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createClient } from '@supabase/supabase-js';
import handler from '../api/fetch-article.js';
import { isWechatArticleUrl, parseWechatArticle } from '../src/services/articleService.js';
import { importWechatRow, planImports } from '../src/services/wechatImport.js';

const url = 'https://mp.weixin.qq.com/s/Example_1';
const biz = 'MzkwMjcyNzc1MA==';
const cover = 'https://mmbiz.qpic.cn/mmbiz_jpg/abc/0?wx_fmt=jpeg&wxfrom=1';
const html = `<meta content="RIEMer's Space | 经验分享" property='og:title'>
<meta content="//mmbiz.qpic.cn/mmbiz_jpg/abc/0?wx_fmt=jpeg&amp;wxfrom=1" property="og:image">
<script>var biz = "${biz}"; var ct = "1704067199";</script>
<div id="js_content"><p>本期分享嘉宾的真实经历。</p><img data-src="https://mmbiz.qpic.cn/qr/0"></div><script>`;

test('extracts the original share image, title and China date, never an inline QR code', () => {
  const result = parseWechatArticle(html);
  assert.deepEqual(result.covers, [cover]);
  assert.equal(result.title, '经验分享');
  assert.equal(result.date, '2024-01-01');
  assert.equal(result.biz, biz);
  assert.match(result.content, /真实经历/);
  const noImage = html.replace('og:image', 'unknown');
  assert.deepEqual(parseWechatArticle(noImage).covers, []);
  const fallback = String.raw`var msg_cdn_url = "http:\/\/mmbiz.qpic.cn\/asset\/0?x=1\x26y=2";`;
  assert.deepEqual(parseWechatArticle(noImage + fallback).covers, ['https://mmbiz.qpic.cn/asset/0?x=1&y=2']);
});

test('rejects unrelated hosts, temporary links, non-article pages and external covers', () => {
  assert.ok(isWechatArticleUrl(url));
  assert.ok(isWechatArticleUrl('https://mp.weixin.qq.com/s?__biz=abc&mid=123&idx=1&sn=abc#rd'));
  for (const value of [url + '?tempkey=1', url.replace('.com', '.com.example.org'), 'https://example.org/?mp.weixin.qq.com', [url]]) {
    assert.equal(isWechatArticleUrl(value), false);
  }
  assert.throws(() => parseWechatArticle('<title>微信公众平台</title>环境异常'), /验证/);
  assert.deepEqual(parseWechatArticle(html.replace('qpic.cn', 'qpic.cn.example.org')).covers, []);
});

async function runHandler(t, page, image) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    requests.push(target);
    if (target === url) {
      assert.equal(options.redirect, 'manual');
      return new Response(page);
    }
    assert.equal(options.redirect, 'error');
    return new Response(image);
  });
  const res = {
    setHeader() {}, status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; },
  };
  await handler({ query: { url, format: 'article' }, method: 'GET' }, res);
  return { ...res, requests };
}

test('API returns upload-ready data rather than a hotlink or HTML', async t => {
  const bytes = Buffer.from('ffd8ff010203040506070809ffd9', 'hex');
  const res = await runHandler(t, html, bytes);
  assert.equal(res.code, 200);
  assert.deepEqual(res.requests, [url, cover]);
  assert.equal(res.payload.article.coverImage, 'data:image/jpeg;base64,' + bytes.toString('base64'));
  assert.equal(res.payload.article.covers, undefined);
});

test('image refusal leaves the article usable', async t => {
  const res = await runHandler(t, html, '<html>forbidden</html>');
  assert.equal(res.code, 200);
  assert.match(res.payload.article.coverError, /失败/);
  assert.equal(res.payload.article.coverImage, undefined);
});

test('verification response never becomes an archive', async t => {
  const res = await runHandler(t, '<title>环境异常</title>');
  assert.equal(res.code, 422);
  assert.deepEqual(res.requests, [url]);
});

const data = 'data:image/png;base64,aGVsbG8=';
function setup(t, overrides = {}) {
  const article = { ...parseWechatArticle(html), coverImage: data, ...overrides };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ article }));
  return {
    user: { id: 'member' }, articles: [], prefixes: [],
    addArticle: t.mock.fn(async a => ({ ...a, id: 7 })),
    updateArticle: t.mock.fn(async () => ({ success: true })),
    notify: t.mock.fn(),
  };
}

test('batch insert carries cover, deduplicates tracking URLs and leaves assigned covers intact', async t => {
  const opts = setup(t);
  const [first, duplicate, existing] = planImports([url, url + '?scene=3', url + '2'],
    [{ url: url + '2', id: 2, coverImage: 'manual' }]);
  assert.equal(duplicate.status, 'dup');
  assert.equal(existing.status, 'exists');
  const result = await importWechatRow(first, opts);
  assert.equal(result.status, 'ok');
  assert.equal(opts.addArticle.mock.calls[0].arguments[0].coverImage, data);
  assert.equal(opts.notify.mock.callCount(), 1);
});

test('backfill only updates the cover under a conditional write and emits no new-article notification', async t => {
  const opts = setup(t);
  const [row, unknown] = planImports([url, url + '2'], [{ id: 4, title: '手工标题', url }], true);
  assert.equal(unknown.status, 'exists');
  await importWechatRow(row, opts);
  assert.deepEqual(opts.updateArticle.mock.calls[0].arguments,
    [4, { coverImage: data }, 'member', { onlyMissingCover: true }]);
  assert.equal(opts.notify.mock.callCount(), 0);
  assert.equal(opts.addArticle.mock.callCount(), 0);
});

test('extension skips historical posts and same article with a different link', async t => {
  const opts = setup(t);
  opts.installedAt = Date.now();
  assert.equal((await importWechatRow({ url }, opts)).status, 'old');
  opts.installedAt = 1;
  assert.equal((await importWechatRow({ url }, opts)).status, 'ok');
  assert.equal((await importWechatRow({ url: url + '2' }, opts)).status, 'exists');
  assert.equal(opts.addArticle.mock.callCount(), 1);
});

test('extension rejects unrelated accounts', async t => {
  const opts = setup(t, { biz: 'other' });
  await assert.rejects(importWechatRow({ url }, { ...opts, installedAt: 1 }), /无法确认/);
  assert.equal(opts.addArticle.mock.callCount(), 0);
});

test('a concurrent manual cover wins, the unused upload is removed, no other fields are changed', async t => {
  const source = readFileSync(new URL('../src/services/articleDbService.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function updateArticleInDb');
  const end = source.indexOf('export async function deleteArticleFromDb', start);
  const removed = t.mock.fn();
  const writes = [];
  const client = createClient('https://example.supabase.co', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (path, options) => {
      writes.push({ params: new URL(path).searchParams, body: JSON.parse(options.body) });
      return Response.json({ code: 'PGRST116', details: 'The result contains 0 rows', message: 'No rows' },
        { status: 406 });
    } },
  });
  const update = new Function('supabase', 'removeArticleCover', 'uploadArticleCover',
    'isImageDataUrl', 'isSupabaseConfigured',
    source.slice(start, end).replace('export ', '') + '\nreturn updateArticleInDb;')(
    client, removed, async () => ({ publicUrl: 'new', path: 'unused' }), () => true, true);
  const result = await update(7, { coverImage: data }, { onlyMissingCover: true, sourceUrl: url });
  assert.equal(result.success, false);
  assert.match(result.error, /未覆盖/);
  assert.deepEqual(removed.mock.calls[0].arguments, ['unused']);
  assert.equal(writes[0].params.get('url'), 'eq.' + url);
  assert.equal(writes[0].params.get('or'), '(cover_image.is.null,cover_image.eq."")');
  assert.deepEqual(Object.keys(writes[0].body), ['cover_image', 'updated_at']);
});

const extension = file => readFileSync(new URL('../tools/wechat-sync/' + file, import.meta.url), 'utf8');
test('extension only forwards public parameters on visible published links', () => {
  const messages = [];
  const long = 'https://mp.weixin.qq.com/s?__biz=' + biz + '&mid=123&idx=1&sn=' + 'f'.repeat(32);
  const nodes = [long + '&token=private', long + '&tempkey=private', url + '?scene=1', url + 'hidden', url + 'draft']
    .map((href, i) => ({ href, dataset: {}, getClientRects: () => i === 3 ? [] : [1],
      closest: () => i !== 4, querySelector: () => null }));
  runInNewContext(extension('published.js'), {
    URL, setTimeout() {}, chrome: { runtime: { sendMessage: msg => messages.push(msg) } },
    MutationObserver: class { observe() {} }, document: { querySelectorAll: () => nodes },
  });
  assert.equal(messages.length, 1);
  assert.deepEqual([...messages[0].urls], [new URL(long).href.replace('==', '%3D%3D'), url]);
});

test('only the assigned admin tab can take a job, repeated reports do not create another tab', async () => {
  const area = () => {
    const values = {};
    return { get: async () => ({ ...values }), set: async data => Object.assign(values, data) };
  };
  let listener, install;
  const tabs = [];
  const chrome = {
    storage: { local: area(), session: area() },
    runtime: {
      onInstalled: { addListener(fn) { install = fn; } },
      onMessage: { addListener(fn) { listener = fn; } },
    },
    tabs: { create: async args => ({ id: tabs.push(args) }), onRemoved: { addListener() {} } },
    action: { setBadgeText() {} },
  };
  runInNewContext(extension('worker.js'), { chrome });
  await install({ reason: 'install' });
  const send = (type, id, origin = 'https://riemerland.com') => new Promise(resolve =>
    listener({ type, urls: [url] }, { frameId: 0, tab: { id }, origin }, resolve));
  const discover = () => send('discover', 42, 'https://mp.weixin.qq.com');
  await Promise.all([discover(), discover()]);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].active, false);
  assert.equal(await send('ready', 2), undefined);
  assert.equal(await send('ready', 1, 'https://example.org'), undefined);
  assert.deepEqual([...(await send('ready', 1)).urls], [url]);
  await send('archived', 1);
  await discover();
  assert.equal(tabs.length, 1);
});
