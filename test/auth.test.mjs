// Simulated ServiceNow: a session has one valid CSRF token; open tabs and the nav_to page expose tokens.
// Run with `npm test` (Node 20+, no dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const SNOW = fileURLToPath(new URL('../snow.js', import.meta.url));
const VALID = 'a'.repeat(32);
const STALE = 'b'.repeat(32);
const GUEST = 'c'.repeat(32);
const settings = { instance: 'https://example.service-now.com' };
const JSON_H = { 'content-type': 'application/json' };

let run = 0;
// world: { tabs: [{ id, lastAccessed, discarded, g_ck }], page: token | null, writeAcl: boolean }
async function fresh(world) {
  const stats = { api: 0, unauth: 0, writes: 0 };
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: { query: async () => world.tabs.map(({ id, lastAccessed, discarded }) => ({ id, lastAccessed, discarded })) },
    scripting: {
      executeScript: async ({ target }) => {
        const tab = world.tabs.find(t => t.id === target.tabId);
        if (tab.discarded) throw new Error('Cannot access contents of the page');
        return [{ result: tab.g_ck }];
      },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/nav_to.do') {
      const body = world.page ? `<script>window.g_ck = '${world.page}';</script>` : '<html>login</html>';
      return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    stats.api++;
    if ((init.headers || {})['X-UserToken'] !== VALID) {
      stats.unauth++;
      return new Response(JSON.stringify({ error: { message: 'User Not Authenticated' } }), { status: 401, headers: JSON_H });
    }
    if ((init.method || 'GET') !== 'GET') {
      stats.writes++;
      if (world.writeAcl === false) return new Response(JSON.stringify({ error: { message: 'ACL' } }), { status: 403, headers: JSON_H });
    }
    return new Response(JSON.stringify({ result: [] }), { status: 200, headers: JSON_H });
  };
  // A new URL each time gives a fresh module, so the token cache starts empty.
  const mod = await import(pathToFileURL(SNOW).href + '?run=' + ++run);
  return { mod, stats };
}

test('one tab with a valid token takes the fast path', async () => {
  const { mod, stats } = await fresh({ tabs: [{ id: 1, g_ck: VALID }], page: null });
  await mod.checkSession(settings);
  assert.equal(stats.api, 1);
});

test('newest tab holds a stale token, older tab is valid', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, lastAccessed: 100, g_ck: VALID }, { id: 2, lastAccessed: 200, g_ck: STALE }], page: null });
  await mod.checkSession(settings);
});

test('stale token listed first, valid one second', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, g_ck: STALE }, { id: 2, g_ck: VALID }], page: null });
  await mod.checkSession(settings);
});

test('only tab is stale (logged-out page), the nav_to page has the valid token', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, g_ck: GUEST }], page: VALID });
  await mod.checkSession(settings);
});

test('no tab open, the nav_to page has the valid token', async () => {
  const { mod } = await fresh({ tabs: [], page: VALID });
  await mod.checkSession(settings);
});

test('a discarded tab is skipped', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, discarded: true, g_ck: VALID }], page: VALID });
  await mod.checkSession(settings);
});

test('a tab without g_ck falls through to the page token', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, g_ck: undefined }], page: VALID });
  await mod.checkSession(settings);
});

test('nothing valid: AuthError that says what was tried', async () => {
  const { mod } = await fresh({ tabs: [{ id: 1, g_ck: STALE }], page: null });
  await assert.rejects(() => mod.checkSession(settings), e => {
    assert.equal(e.constructor.name, 'AuthError');
    assert.match(e.message, /Not signed in to ServiceNow/);
    assert.match(e.message, /HTTP 401/);
    assert.match(e.message, /1 rejected/);
    return true;
  });
});

test('20 parallel calls with a stale tab first all succeed and share one token search', async () => {
  const { mod, stats } = await fresh({ tabs: [{ id: 1, lastAccessed: 200, g_ck: STALE }, { id: 2, lastAccessed: 100, g_ck: VALID }], page: null });
  await Promise.all(Array.from({ length: 20 }, () => mod.checkSession(settings)));
  assert.ok(stats.unauth <= 3, `rejected requests: ${stats.unauth}`);
});

test('a write refused by an access rule (403) is a PermissionError, not a sign-in problem', async () => {
  const { mod, stats } = await fresh({ tabs: [{ id: 1, g_ck: VALID }], page: null, writeAcl: false });
  await assert.rejects(() => mod.postNote(settings, 'incident', '0'.repeat(32), 'comments', 'hi'), e => e.constructor.name === 'PermissionError');
  assert.ok(stats.writes <= 2, `write attempts: ${stats.writes}`);
});

test('no instance saved yet: SetupError, and no request is made', async () => {
  const { mod, stats } = await fresh({ tabs: [], page: null });
  await assert.rejects(() => mod.checkSession({ instance: '' }), e => {
    assert.equal(e.constructor.name, 'SetupError');
    assert.ok(e instanceof mod.AuthError, 'handled like a sign-in problem');
    assert.match(e.message, /Settings/);
    return true;
  });
  assert.equal(stats.api, 0);
});
