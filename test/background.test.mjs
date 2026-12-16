// The worker's event wiring, with a stubbed chrome.*: first-run settings page and retry-after-sign-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';

const BACKGROUND = fileURLToPath(new URL('../background.js', import.meta.url));
const wait = ms => new Promise(r => setTimeout(r, ms));

async function boot(initial = {}) {
  const store = { instance: 'https://example.service-now.com', ...initial };
  const on = {};
  const ev = name => ({ addListener: f => { on[name] = f; } });
  const calls = { api: 0, options: 0 };
  globalThis.chrome = {
    runtime: { id: 'x', onInstalled: ev('installed'), onStartup: ev('startup'), onMessage: ev('msg'), openOptionsPage: () => { calls.options++; } },
    alarms: { onAlarm: ev('alarm'), clear: async () => {}, create: () => {} },
    notifications: { onClicked: ev('notif'), create: () => {}, clear: () => {} },
    tabs: { onUpdated: ev('tabs'), query: async () => [], create: () => {} },
    scripting: { executeScript: async () => [] },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, setTitle: () => {} },
    storage: { local: {
      get: async keys => { const ks = Array.isArray(keys) ? keys : [keys]; return Object.fromEntries(ks.filter(k => k in store).map(k => [k, store[k]])); },
      set: async o => { Object.assign(store, o); },
    } },
  };
  globalThis.fetch = async url => {
    if (String(url).includes('/api/now/')) calls.api++;
    return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
  };
  await import(pathToFileURL(BACKGROUND).href + '?boot=' + Math.random());
  return { store, on, calls };
}

test('first install opens the settings page; an update does not', async () => {
  const { on, calls } = await boot();
  await on.installed({ reason: 'update' });
  assert.equal(calls.options, 0);
  await on.installed({ reason: 'install' });
  assert.equal(calls.options, 1);
});

test('a ServiceNow tab finishing a load while signed out triggers one retry per 15 seconds', async () => {
  const { store, on, calls } = await boot();
  const fire = async (change, tab) => { const before = calls.api; await on.tabs(1, change, tab); await wait(300); return calls.api - before; };
  const sn = { url: 'https://example.service-now.com/x' };

  store.authError = false;
  assert.equal(await fire({ status: 'complete' }, sn), 0, 'signed in: nothing to retry');
  store.authError = true;
  assert.equal(await fire({ status: 'complete' }, { url: 'https://example.com/' }), 0, 'other site');
  assert.equal(await fire({ status: 'loading' }, sn), 0, 'still loading');
  assert.ok(await fire({ status: 'complete' }, sn) > 0, 'retries');
  assert.equal(await fire({ status: 'complete' }, sn), 0, 'throttled');
});

test('no instance saved: a tab load never triggers a request', async () => {
  const { store, on, calls } = await boot({ instance: '' });
  store.authError = true;
  await on.tabs(1, { status: 'complete' }, { url: 'https://example.service-now.com/x' });
  await wait(200);
  assert.equal(calls.api, 0);
});
