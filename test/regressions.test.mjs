// Regression tests for defects found in code review. Run with `npm test` (Node 20+, no dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SNOW = fileURLToPath(new URL('../snow.js', import.meta.url));
const JSON_H = { 'content-type': 'application/json' };
const json = body => new Response(JSON.stringify(body), { status: 200, headers: JSON_H });

let run = 0;
// A new URL each time gives a fresh module, so the token cache starts empty.
const freshSnow = () => import(pathToFileURL(SNOW).href + '?run=' + ++run);

// ---- One token cache per instance -----------------------------------------------------------------

test('a token found for one instance is never sent to another', async () => {
  const A = 'https://a.service-now.com';
  const B = 'https://b.service-now.com';
  const TOKEN_A = 'a'.repeat(32);
  const TOKEN_B = 'b'.repeat(32);
  const sent = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: { query: async ({ url }) => [{ id: url.startsWith(A) ? 1 : 2, lastAccessed: 1 }] },
    scripting: { executeScript: async ({ target }) => [{ result: target.tabId === 1 ? TOKEN_A : TOKEN_B }] },
  };
  globalThis.fetch = async (url, init = {}) => {
    sent.push({ host: new URL(url).origin, token: (init.headers || {})['X-UserToken'] || '' });
    return json({ result: [] });
  };
  const snow = await freshSnow();
  await snow.checkSession({ instance: A });
  await snow.checkSession({ instance: B });
  for (const { host, token } of sent) assert.equal(token, host === A ? TOKEN_A : TOKEN_B, `token sent to ${host}`);
});

test('two instances searching for a token at the same time each get their own', async () => {
  const A = 'https://a.service-now.com';
  const B = 'https://b.service-now.com';
  const TOKEN_A = 'a'.repeat(32);
  const TOKEN_B = 'b'.repeat(32);
  const sent = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: { query: async ({ url }) => [{ id: url.startsWith(A) ? 1 : 2, lastAccessed: 1 }] },
    scripting: {
      executeScript: async ({ target }) => {
        await new Promise(resolve => setTimeout(resolve, 20)); // keep both searches in flight together
        return [{ result: target.tabId === 1 ? TOKEN_A : TOKEN_B }];
      },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    sent.push({ host: new URL(url).origin, token: (init.headers || {})['X-UserToken'] || '' });
    return json({ result: [] });
  };
  const snow = await freshSnow();
  await Promise.all([snow.checkSession({ instance: A }), snow.checkSession({ instance: B })]);
  assert.ok(sent.length >= 2);
  for (const { host, token } of sent) assert.equal(token, host === A ? TOKEN_A : TOKEN_B, `token sent to ${host}`);
});

// ---- A malformed timestamp must not fail the whole poll -------------------------------------------

test('a row with an unparseable timestamp is listed with an empty date instead of failing the poll', async () => {
  const sysId = '1'.repeat(32);
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: { query: async () => [] },
    scripting: { executeScript: async () => [{ result: undefined }] },
  };
  globalThis.fetch = async url => {
    const u = new URL(url);
    if (u.pathname === '/nav_to.do') {
      return new Response(`<script>var g_ck = '${'d'.repeat(32)}';</script>`, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    const assignedIncident = u.pathname.endsWith('/incident') && (u.searchParams.get('sysparm_query') || '').includes('assigned_to');
    return json({
      result: assignedIncident
        ? [{ sys_id: { value: sysId }, number: { display_value: 'INC1' }, state: { display_value: 'New' },
            sys_created_on: { value: '2026-01-02 03:04:05' }, sys_updated_on: { value: 'not-a-date' } }]
        : [],
    });
  };
  const snow = await freshSnow();
  const data = await snow.fetchAll({ instance: 'https://example.service-now.com' });
  assert.equal(data.assigned.length, 1);
  assert.equal(data.assigned[0].updatedAt, '');
  assert.equal(data.assigned[0].createdAt, '2026-01-02T03:04:05.000Z');
});

// ---- "Needs reply" means waiting on the requester --------------------------------------------------

test('needsReply matches states and hold reasons that wait on the requester only', async () => {
  const { needsReply } = await freshSnow();
  const cases = [
    [{ state: 'Awaiting Caller' }, true],
    [{ state: 'Awaiting User Info' }, true],
    [{ state: 'On Hold', holdReason: 'Awaiting Caller' }, true],
    [{ state: 'Awaiting more info' }, true],
    [{ state: 'Pending Customer' }, true],
    [{ state: 'Pending' }, true],
    [{ state: 'More information needed' }, true],
    [{ state: 'Pending Approval' }, false],
    [{ state: 'Pending Change' }, false],
    [{ state: 'Awaiting Vendor' }, false],
    [{ state: 'On Hold', holdReason: 'Awaiting Problem' }, false],
    [{ state: 'Caller Responded' }, false],
    [{ state: 'Work in Progress' }, false],
    [{ state: 'Scheduled', holdReason: '' }, false],
    [{}, false],
  ];
  for (const [ticket, expected] of cases) {
    assert.equal(needsReply(ticket), expected, JSON.stringify(ticket));
  }
});

// ---- Leaving a ticket while a write is still in flight ---------------------------------------------

// Just enough of a DOM for detail.js: elements, text, children, a few selectors and events.
class FakeNode {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attrs: {}, listeners: {}, className: '', hidden: false, value: '',
      checked: false, disabled: false, name: '', type: '', placeholder: '', ownText: '', style: { setProperty() {} } });
  }
  set textContent(text) { this.children = []; this.ownText = String(text); }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.ownText = ''; this.append(...nodes); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] || []) fn(event); return true; }
  focus() {}
  matches(selector) {
    const [, tag, cls, attrs, checked] = /^([a-z]*)(?:\.([\w-]+))?((?:\[[^\]]+\])*)(:checked)?$/.exec(selector);
    if (tag && this.tag !== tag) return false;
    if (cls && !this.className.split(' ').includes(cls)) return false;
    if (checked && !this.checked) return false;
    for (const [, name, expected] of attrs.matchAll(/\[([\w-]+)="([^"]*)"\]/g)) if (String(this[name]) !== expected) return false;
    return true;
  }
  queryAll(selector) {
    return this.children.flatMap(child => (child.queryAll ? [...(child.matches(selector) ? [child] : []), ...child.queryAll(selector)] : []));
  }
  querySelectorAll(selector) { return this.queryAll(selector); }
  querySelector(selector) { return this.queryAll(selector)[0] || null; }
}

function setUpDetail() {
  const A = { id: 'incident:' + 'a'.repeat(32), kind: 'incident', tag: 'INC', sysId: 'a'.repeat(32), number: 'INC1' };
  const B = { id: 'incident:' + 'b'.repeat(32), kind: 'incident', tag: 'INC', sysId: 'b'.repeat(32), number: 'INC2' };
  const store = new Map();
  globalThis.document = { createElement: tag => new FakeNode(tag) };
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  let releaseNote = () => {};
  globalThis.chrome = {
    storage: { local: { get: async () => ({ data: { meId: 'c'.repeat(32) } }) } },
    runtime: {
      sendMessage: async msg => {
        if (msg.type === 'note') await new Promise(resolve => { releaseNote = resolve; }); // the write is still in flight
        if (msg.type === 'detail') {
          return { ok: true, data: { kind: msg.kind, sysId: msg.sysId, number: 'N', title: 'T', state: 'New', priority: '', holdReason: '',
            description: '', fields: [], journal: { entries: [], unavailable: false }, slas: [], assignedToId: '', assignedTo: '' } };
        }
        return { ok: true };
      },
    },
  };
  return { A, B, store, release: () => releaseNote() };
}

const buttonNamed = (root, text) => root.querySelectorAll('button').find(button => button.textContent === text);
const typeInto = (root, text) => {
  const box = root.querySelector('textarea');
  box.value = text;
  box.dispatchEvent(new Event('input'));
};

async function startPost(composerEl, text) {
  typeInto(composerEl, text);
  buttonNamed(composerEl, 'Post').onclick(); // opens the confirm bar
  return buttonNamed(composerEl.querySelector('.confirm'), 'Post').onclick(); // confirms: the write starts
}

test('a post that finishes after the user opened another ticket clears its own draft and leaves the other one alone', async () => {
  const { A, B, store, release } = setUpDetail();
  const { mountDetail } = await import('../detail.js');
  const bodyEl = new FakeNode('div');
  const composerEl = new FakeNode('div');
  const detail = mountDetail({ bodyEl, composerEl });

  await detail.open(A);
  const finishing = startPost(composerEl, 'text for A');
  assert.equal(store.get('snow-draft:' + A.id), 'text for A');

  detail.close();
  await detail.open(B);
  typeInto(composerEl, 'draft for B');
  release();
  await finishing;

  assert.equal(store.has('snow-draft:' + A.id), false, 'the text that was sent is no longer a draft of A');
  assert.equal(store.get('snow-draft:' + B.id), 'draft for B', "B's draft is untouched");
  assert.equal(composerEl.querySelector('textarea').value, 'draft for B');
  assert.equal(composerEl.querySelector('.status-line').textContent, '', "A's result does not show on B");
  assert.ok(buttonNamed(composerEl, 'Post').disabled === false, "B's Post button is not left disabled by A's request");
});

test('a post that finishes after the user went back to the list still clears its draft, without errors', async () => {
  const { A, store, release } = setUpDetail();
  const { mountDetail } = await import('../detail.js');
  const composerEl = new FakeNode('div');
  const detail = mountDetail({ bodyEl: new FakeNode('div'), composerEl });

  await detail.open(A);
  const finishing = startPost(composerEl, 'text for A');
  detail.close();
  release();
  await finishing; // rejects if it touches the closed ticket

  assert.equal(store.has('snow-draft:' + A.id), false);
});

test('a post that finishes while its ticket is still open clears the box and reports success', async () => {
  const { A, store, release } = setUpDetail();
  const { mountDetail } = await import('../detail.js');
  const composerEl = new FakeNode('div');
  const detail = mountDetail({ bodyEl: new FakeNode('div'), composerEl });

  await detail.open(A);
  const finishing = startPost(composerEl, 'text for A');
  release();
  await finishing;

  assert.equal(store.has('snow-draft:' + A.id), false);
  assert.equal(composerEl.querySelector('textarea').value, '');
  assert.equal(composerEl.querySelector('.status-line').textContent, 'Comment posted.');
});
