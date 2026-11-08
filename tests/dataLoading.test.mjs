import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const authSource = readFileSync(new URL('../src/contexts/AuthContext.jsx', import.meta.url), 'utf8');
const taskSource = readFileSync(new URL('../src/pages/internal/Tasks.jsx', import.meta.url), 'utf8');

test('real SDK token refresh completes when the production auth listener loads profiles', async () => {
  const user = { id: 'test-user', email: 'test@example.com' };
  let reads = 0;
  const client = createClient('https://example.supabase.co', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false,
      lock: async (_name, _timeout, fn) => fn() },
    global: { fetch: async (url) => {
      const data = String(url).includes('/auth/v1/token')
        ? { access_token: 'test-token', refresh_token: 'test-refresh', expires_in: 3600, token_type: 'bearer', user }
        : (reads++, [user]);
      return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } },
  });
  await client.auth.initialize();
  // Execute the actual production listener against a real SDK and mocked HTTP responses.
  const start = authSource.indexOf('    const profileTimers = new Set();');
  const end = authSource.indexOf('\n  }, []);', start);
  const install = new Function('supabase', 'fetchProfile', 'getReachable', 'userRef', 'setUser', 'getCachedProfile', 'cacheProfile', authSource.slice(start, end));
  const cleanup = install(client, async () => { await client.from('profiles').select('*'); }, () => true,
    { current: user }, () => {}, () => null, () => {});
  let deadline;
  try {
    const result = await Promise.race([
      client.auth.refreshSession({ refresh_token: 'test-refresh' }).then(() => 'finished'),
      new Promise(resolve => { deadline = setTimeout(() => resolve('blocked'), 1000); }),
    ]);
    assert.equal(result, 'finished', 'profile query must not hold the auth callback open');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(reads > 0, 'profile queries should reach HTTP');
  } finally {
    clearTimeout(deadline);
    cleanup();
  }
});

function taskEffect(query) {
  const start = taskSource.indexOf('  // 启动后异步尝试从 Supabase');
  const end = taskSource.indexOf('\n  const [showForm', start);
  const listeners = new Map();
  const timers = new Map();
  const state = { loaded: { current: false }, tasks: null };
  let cleanup;
  const surface = { visibilityState: 'visible',
    addEventListener: (event, fn) => listeners.set(event, fn),
    removeEventListener: (event) => listeners.delete(event) };
  const run = new Function('useRef', 'useEffect', 'isAuthenticated', 'isSupabaseConfigured', 'supabaseOk', 'supabase', 'rowToTask', 'readLocalTasks', 'LEGACY_SEED_IDS', 'setTasks', 'window', 'document', 'setTimeout', 'clearTimeout', taskSource.slice(start, end));
  run(() => state.loaded, fn => { cleanup = fn(); }, true, true, true,
    { from: () => ({ select: () => ({ order: query }) }) }, row => row, () => [], new Set(),
    tasks => { state.tasks = tasks; }, surface, surface,
    fn => { const id = timers.size + 1; timers.set(id, fn); return id; }, id => timers.delete(id));
  return { state, listeners, timers, cleanup };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('tasks retry a failed initial load, deduplicate requests, and stop after success', async () => {
  let calls = 0;
  const view = taskEffect(async () => ++calls === 1
    ? { data: null, error: new Error('temporary network failure') }
    : { data: [{ id: 'task' }], error: null });
  await tick();
  assert.equal(view.state.loaded.current, false);
  assert.equal(view.timers.size, 1);
  const retry = [...view.timers.values()][0];
  retry();
  view.listeners.get('online')();
  await tick();
  assert.equal(calls, 2);
  assert.deepEqual(view.state.tasks, [{ id: 'task' }]);
  view.listeners.get('focus')();
  assert.equal(calls, 2);
  view.cleanup();
  assert.equal(view.listeners.size, 0);
});

test('tasks ignore late responses after leaving the page', async () => {
  let resolve;
  const view = taskEffect(() => new Promise(done => { resolve = done; }));
  view.cleanup();
  resolve({ data: [{ id: 'stale' }], error: null });
  await tick();
  assert.equal(view.state.tasks, null);
  assert.equal(view.state.loaded.current, false);
});
