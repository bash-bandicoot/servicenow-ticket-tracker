export const DEFAULTS = {
  instance: '', // set on first run, e.g. https://yourcompany.service-now.com
  intervalMin: 5,
  notify: true,
};

// How long one ServiceNow request may take before the extension gives up on it.
const REQUEST_TIMEOUT_MS = 45_000;

// Built-in "Me" dynamic filter; javascript: in a URL query is blocked by ServiceNow.
const ME = 'DYNAMIC90d1921e5f510100a9ad2572f2b477fe';

// One entry per ServiceNow table. `mine` lists the fields that make a record "raised by you".
export const KINDS = {
  // `open` adds the state codes that still have `active=true` but are finished (an incident stays active
  // while Resolved). Codes are the default ServiceNow state values for each table; customised state lists may need editing here.
  incident: { table: 'incident', form: 'incident', tag: 'INC', mine: ['caller_id', 'opened_by'], open: 'stateNOT IN6,7,8' },
  ritm: { table: 'sc_req_item', form: 'sc_req_item', tag: 'RITM', mine: ['requested_for', 'opened_by'], open: 'stateNOT IN3,4,9' },
  change: { table: 'change_request', form: 'change_request', tag: 'CHG', mine: ['requested_by', 'opened_by'] },
  // Tasks: shown under Assigned and Group queue; "raised by me" makes no sense for system-opened tasks.
  sctask: { table: 'sc_task', form: 'sc_task', tag: 'SCTASK', mine: [], open: 'stateNOT IN3,4,7' },
  ctask: { table: 'change_task', form: 'change_task', tag: 'CTASK', mine: [] },
  problem: { table: 'problem', form: 'problem', tag: 'PRB', mine: ['opened_by'] },
};

// Saved values override the defaults, except that an empty or missing value falls back to the default.
export async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const usable = Object.entries(stored).filter(([, value]) => value !== '' && value !== null && value !== undefined);
  return { ...DEFAULTS, ...Object.fromEntries(usable) };
}

// Trims the address and drops any trailing slashes so paths can be appended directly.
export function normalizeUrl(url) {
  const text = url || '';
  return text.trim().replace(/\/+$/, '');
}

export class AuthError extends Error {}
// No instance URL saved yet (first run). Handled like a sign-in problem: grey badge, message, no alarm.
export class SetupError extends AuthError {}

// Tokens belong to one instance: keyed by origin so a token is never sent to a different host.
const tokenCache = new Map(); // origin -> last token that worked
const resolving = new Map(); // origin -> the token search in progress, shared by every request that needs it
let lastSearch = ''; // what the last search found, shown when sign-in fails
const TOKEN_RE = /g_ck\s*[=:]\s*['"]([0-9a-fA-F]{20,})['"]/;

// ServiceNow rejects session-cookie REST calls without the page's CSRF token (g_ck).
// Every open ServiceNow tab is a candidate, most recently used first: a tab left over from before a
// session expired (or sitting on the logged-out page) still reports a token, but one the server rejects.
async function tokensFromTabs(origin) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: origin + '/*' }); } catch {}
  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const tokens = [];
  for (const tab of tabs) {
    if (tab.discarded) continue; // not loaded, nothing to read
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: () => window.g_ck });
      const t = res && res.result;
      if (typeof t === 'string' && t.length >= 16 && !tokens.includes(t)) tokens.push(t);
    } catch {}
  }
  return { tabs: tabs.length, tokens };
}

async function tokenFromPage(base) {
  try {
    const r = await fetch(base + '/nav_to.do', { credentials: 'include', signal: AbortSignal.timeout(20000) });
    const m = TOKEN_RE.exec(await r.text());
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

const requestHeaders = (token, hasBody) => ({
  Accept: 'application/json',
  'X-Requested-With': 'XMLHttpRequest',
  ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { 'X-UserToken': token } : {}),
});

// 'ok' = signed in with this token; 'maybe' = the server answered 403 (signed in, maybe no access to the table);
// 'bad' = rejected, or the sign-in page came back instead of JSON.
async function probe(base, token) {
  try {
    const r = await fetch(`${base}/api/now/table/incident?sysparm_limit=1&sysparm_fields=sys_id`, {
      credentials: 'include', headers: requestHeaders(token), signal: AbortSignal.timeout(20000),
    });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) return 'ok';
    return r.status === 403 ? 'maybe' : 'bad';
  } catch {
    return 'bad';
  }
}

async function pickToken(settings, retry) {
  const base = normalizeUrl(settings.instance);
  const found = await tokensFromTabs(new URL(base).origin);
  let rejected = 0;
  let maybe = '';
  const works = async t => {
    const v = await probe(base, t);
    if (v === 'maybe') maybe ||= t;
    if (v === 'bad') rejected++;
    return v === 'ok';
  };
  const describe = page => `${found.tabs} ServiceNow tab(s) open, ${found.tokens.length} with a token, ${rejected} rejected, page token ${page}`;

  // A lone tab token is used as is on the first attempt; the request itself shows if it is stale.
  if (!retry && found.tokens.length === 1) { lastSearch = describe('not needed'); return found.tokens[0]; }
  for (const t of found.tokens) if (await works(t)) { lastSearch = describe('not needed'); return t; }

  // No usable tab token: read one from the page itself. With no tab at all there is nothing to compare, so trust it.
  const page = await tokenFromPage(base);
  const fresh = page && !found.tokens.includes(page);
  if (fresh && ((!retry && !found.tokens.length) || (await works(page)))) { lastSearch = describe('used'); return page; }
  lastSearch = describe(page ? 'rejected' : 'not found');
  return maybe;
}

// `stale` is the token that just failed; if another request already replaced it, use the new one.
async function resolveToken(settings, stale, retry) {
  const origin = new URL(normalizeUrl(settings.instance)).origin;
  const cached = tokenCache.get(origin);
  if (cached && cached !== stale) return cached;
  if (!resolving.has(origin)) {
    const search = pickToken(settings, retry)
      .then(token => { tokenCache.set(origin, token); return token; })
      .finally(() => resolving.delete(origin));
    resolving.set(origin, search);
  }
  return resolving.get(origin);
}

export class PermissionError extends Error {}

// Runs in the background worker only: a 401 fetched from a popup page triggers Chrome's Basic-auth dialog.
async function call(settings, path, { method = 'GET', params, body } = {}) {
  if (!normalizeUrl(settings.instance)) throw new SetupError('Enter your ServiceNow URL in Settings to get started.');
  const url = normalizeUrl(settings.instance) + path + (params ? '?' + new URLSearchParams(params) : '');
  let status = 0;
  let json = false;
  let stale = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await resolveToken(settings, stale, attempt > 0);
    let r;
    try {
      r = await fetch(url, {
        method,
        credentials: 'include',
        headers: requestHeaders(token, !!body),
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? 'ServiceNow took too long to respond.' : 'Could not reach ServiceNow.');
    }
    status = r.status;
    json = (r.headers.get('content-type') || '').includes('json');
    if (r.ok && json) return (await r.json()).result;
    if (status !== 401 && status !== 403 && !r.ok) throw new Error('ServiceNow API error ' + status);
    if (!token) break; // no token anywhere, and the search already looked everywhere
    stale = token; // rejected, or the sign-in page came back: look for another token and try once more
  }
  // A 403 on a change that survived a token refresh is an access rule, not a sign-in problem.
  if (method !== 'GET' && status === 403) throw new PermissionError('ServiceNow refused the change (403). You may not have permission on this record.');
  const seen = status === 200 && !json ? 'HTTP 200, sign-in page' : 'HTTP ' + status;
  console.warn('[snow] not signed in:', seen, '|', lastSearch);
  throw new AuthError(`Not signed in to ServiceNow. Open it in a tab, sign in, then refresh. (${seen}; ${lastSearch})`);
}

const DISPLAY = { sysparm_display_value: 'all', sysparm_exclude_reference_link: 'true' };

async function api(settings, table, params) {
  return (await call(settings, `/api/now/table/${table}`, { params: { ...DISPLAY, ...params } })) || [];
}

export async function checkSession(settings) {
  await api(settings, 'incident', { sysparm_limit: '1', sysparm_fields: 'sys_id' });
}

const dv = f => (f && typeof f === 'object' ? f.display_value : f) || '';
const rv = f => (f && typeof f === 'object' ? f.value : f) || '';
// ServiceNow date-times are UTC "YYYY-MM-DD HH:MM:SS". A value that does not parse becomes '' so one bad
// row cannot fail the whole poll.
const utc = f => {
  const v = rv(f);
  const date = v ? new Date(v.replace(' ', 'T') + 'Z') : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
};

// Same form as ServiceNow's own ticket links.
function navUrl(instance, target) {
  return `${normalizeUrl(instance)}/nav_to.do?uri=${encodeURIComponent(target)}`;
}

function parse(kind, raw, extra = {}) {
  const k = KINDS[kind];
  const sysId = rv(raw.sys_id);
  return {
    id: kind + ':' + sysId,
    kind,
    tag: k.tag,
    sysId,
    number: dv(raw.number),
    title: dv(raw.short_description),
    state: dv(raw.state),
    priority: dv(raw.priority),
    holdReason: dv(raw.hold_reason),
    assignedTo: dv(raw.assigned_to),
    assignedToId: rv(raw.assigned_to),
    group: dv(raw.assignment_group),
    createdAt: utc(raw.sys_created_on),
    updatedAt: utc(raw.sys_updated_on),
    url: navUrl(extra.instance, `${k.form}.do?sys_id=${sysId}`),
  };
}

const FIELDS = 'sys_id,number,short_description,state,priority,hold_reason,assigned_to,assignment_group,sys_created_on,sys_updated_on';

// Groups you belong to, so the queue works for any user and team.
async function fetchGroups(settings) {
  try {
    const rows = await api(settings, 'sys_user_grmember', { sysparm_query: `user${ME}`, sysparm_fields: 'user,group', sysparm_limit: '100' });
    return { groups: [...new Set(rows.map(r => rv(r.group)).filter(Boolean))], meId: rv(rows[0] && rows[0].user) };
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return { groups: [], meId: '' };
  }
}

// Most lists fit in one request; longer ones are read page by page, up to `max` rows.
const PAGE = 100;
const MAX_ROWS = 500;
const capped = new Set();

async function apiAll(settings, table, params, label) {
  const rows = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const chunk = await api(settings, table, { ...params, sysparm_limit: String(PAGE), sysparm_offset: String(offset) });
    rows.push(...chunk);
    if (chunk.length < PAGE) return rows;
  }
  capped.add(label); // there may be more than we read
  return rows;
}

const openBase = k => ['active=true', k.open].filter(Boolean).join('^');
// Safety net for tables whose finished-state codes are not known here (problems, tasks, local customisations).
const FINISHED = /^(resolved|closed|cancel)/i;
const isOpen = r => !FINISHED.test(dv(r.state));

async function fetchKind(settings, kind, groups) {
  const k = KINDS[kind];
  const base = { sysparm_fields: FIELDS };
  const mine = k.mine.map((f, i) => (i ? '^OR' : '') + `${f}${ME}`).join('');
  const none = Promise.resolve([]);
  const [assigned, raised, inGroups] = await Promise.all([
    apiAll(settings, k.table, { ...base, sysparm_query: `${openBase(k)}^assigned_to${ME}^ORDERBYDESCsys_updated_on` }, 'assigned'),
    mine ? apiAll(settings, k.table, { ...base, sysparm_query: `${openBase(k)}^${mine}^ORDERBYDESCsys_updated_on` }, 'raised') : none,
    // Everything open in your groups, whoever owns it; the unassigned queue is derived from it.
    groups.length ? apiAll(settings, k.table, { ...base, sysparm_query: `${openBase(k)}^assignment_groupIN${groups.join(',')}^ORDERBYDESCsys_updated_on` }, 'queue') : none,
  ]);
  const map = r => parse(kind, r, settings);
  const open = rows => rows.filter(isOpen).map(map);
  return { assigned: open(assigned), raised: open(raised), queueAll: open(inGroups) };
}

// Worst running SLA per ticket (assigned to you or unassigned in your groups), keyed by record sys_id.
async function fetchSla(settings, groups) {
  const scope = `task.assigned_to${ME}` + (groups.length ? `^ORtask.assignment_groupIN${groups.join(',')}` : '');
  try {
    const rows = await api(settings, 'task_sla', {
      sysparm_query: `active=true^${scope}`,
      sysparm_fields: 'task,sla,has_breached,business_percentage',
      sysparm_limit: '500',
    });
    const out = new Map();
    for (const r of rows) {
      const id = rv(r.task);
      const pct = Math.round(parseFloat(rv(r.business_percentage)) || 0);
      const breached = rv(r.has_breached) === 'true' || pct >= 100;
      const prev = out.get(id);
      if (!prev || pct > prev.pct) out.set(id, { pct, breached, name: dv(r.sla) });
    }
    return out;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return new Map();
  }
}

async function fetchApprovals(settings) {
  const rows = await apiAll(settings, 'sysapproval_approver', {
    sysparm_fields: 'sys_id,sysapproval,sysapproval.short_description,state,sys_created_on,sys_updated_on',
    sysparm_query: `state=requested^approver${ME}^ORDERBYDESCsys_created_on`,
  }, 'approvals');
  return rows.map(raw => {
    const sysId = rv(raw.sys_id);
    const doc = dv(raw.sysapproval);
    return {
      id: 'approval:' + sysId, kind: 'approval', tag: 'APR', sysId,
      number: doc, title: dv(raw['sysapproval.short_description']) || 'Approval requested', state: 'Requested', priority: '', assignedTo: '', group: '',
      createdAt: utc(raw.sys_created_on), updatedAt: utc(raw.sys_updated_on),
      url: navUrl(settings.instance, `sysapproval_approver.do?sys_id=${sysId}`),
    };
  });
}

// A state or hold reason that means the ticket is waiting on the person who raised it ("Awaiting Caller",
// "Awaiting User Info", "Pending Customer", a bare "Pending"), not on a vendor, an approval or another team.
const WAITING_ON_REQUESTER = /^\s*pending\s*$|\b(?:await(?:ing)?|pending)\s+(?:more\s+|user\s+|customer\s+|caller\s+)?(?:info(?:rmation)?|input|response|reply|caller|user|customer|requester)\b|\b(?:more|user)\s+info/i;
export const needsReply = t => [t.state, t.holdReason].some(value => WAITING_ON_REQUESTER.test(value || ''));
const SLA_RISK_PCT = 75;

export async function fetchAll(settings) {
  capped.clear();
  const { groups, meId: memberId } = await fetchGroups(settings);
  const [perKind, approvals, sla] = await Promise.all([
    Promise.all(Object.keys(KINDS).map(kind => fetchKind(settings, kind, groups))),
    fetchApprovals(settings),
    fetchSla(settings, groups),
  ]);
  const all = key => perKind.flatMap(r => r[key]);
  const tag = t => {
    const s = sla.get(t.sysId);
    t.sla = s ? (s.breached ? 'breached' : s.pct >= SLA_RISK_PCT ? 'risk' : '') : '';
    t.slaPct = s ? s.pct : 0;
    t.slaName = s ? s.name : '';
    return t;
  };
  const rank = t => (t.sla === 'breached' ? 2 : t.sla === 'risk' ? 1 : 0);
  const assigned = all('assigned').map(tag).sort((a, b) => rank(b) - rank(a));
  const queueAll = all('queueAll').map(tag).sort((a, b) => rank(b) - rank(a));
  const queue = queueAll.filter(t => !t.assignedTo); // unassigned, same objects
  // A ticket assigned to you and raised by you shows once, under Assigned.
  const seen = new Set(assigned.map(t => t.id));
  const raised = all('raised').filter(t => !seen.has(t.id));
  const reply = raised.filter(needsReply);
  await attachPreviews(settings, [...assigned.slice(0, 40), ...queueAll.slice(0, 30), ...reply.slice(0, 10), ...raised.slice(0, 20)]);
  // Needed to assign a ticket to yourself: group membership first, else any ticket already assigned to you.
  const meId = memberId || (assigned[0] && assigned[0].assignedToId) || '';
  return { assigned, queue, queueAll, raised, reply, approvals, groups, meId, capped: [...capped] };
}

export async function fetchState(settings, ticket) {
  const k = KINDS[ticket.kind];
  const rows = await api(settings, k.table, { sysparm_query: 'sys_id=' + ticket.sysId, sysparm_fields: 'state', sysparm_limit: '1' });
  return rows[0] ? dv(rows[0].state) : 'Closed';
}

export function listUrl(settings, query, table = 'task') {
  const target = `${table}_list.do?sysparm_query=${query}`;
  return `${normalizeUrl(settings.instance)}/nav_to.do?uri=${encodeURIComponent(target)}`;
}

// One clause per ticket type (each with its own open-state filter), joined with ^NQ, on the task table.
function union(scopeFor) {
  return Object.values(KINDS)
    .map(k => {
      const scope = scopeFor(k);
      return scope ? `sys_class_name=${k.table}^${openBase(k)}^${scope}` : null;
    })
    .filter(Boolean)
    .join('^NQ');
}
const mineClause = k => (k.mine.length ? k.mine.map((f, i) => (i ? '^OR' : '') + `${f}${ME}`).join('') : null);

export const QUERIES = {
  assigned: () => ({ table: 'task', query: union(() => `assigned_to${ME}`) }),
  queue: groups => ({ table: 'task', query: union(() => `assigned_toISEMPTY^assignment_groupIN${(groups || []).join(',')}`) }),
  queueAll: groups => ({ table: 'task', query: union(() => `assignment_groupIN${(groups || []).join(',')}`) }),
  raised: () => ({ table: 'task', query: union(mineClause) }),
  reply: () => ({ table: 'task', query: union(mineClause) }), // the list above, narrowed by eye: state wording varies
  approvals: () => ({ table: 'sysapproval_approver', query: `state=requested^approver${ME}` }),
};

// Most urgent first: SLA breached, SLA at risk, then ServiceNow priority (1 is highest), then newest update.
// Approvals have no priority or SLA, so the longest-waiting one comes first.
export function compareTickets(a, b) {
  if (a.kind === 'approval' && b.kind === 'approval') return new Date(a.createdAt) - new Date(b.createdAt);
  const sla = t => (t.sla === 'breached' ? 0 : t.sla === 'risk' ? 1 : 2);
  const prio = t => parseInt(t.priority, 10) || 9;
  return sla(a) - sla(b) || prio(a) - prio(b) || new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt);
}

// ---- Last comment preview ---------------------------------------------------------------------

export function cleanText(text, max = 0) {
  const t = String(text || '').replace(/\[\/?code\]/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return max && t.length > max ? t.slice(0, max - 1) + '\u2026' : t;
}

const SYS_ID = /^[0-9a-f]{32}$/;

function journalEntry(r) {
  return {
    kind: rv(r.element) === 'work_notes' ? 'work_notes' : 'comments',
    by: dv(r.sys_created_by),
    at: utc(r.sys_created_on),
    text: dv(r.value),
  };
}

// Newest comment or work note per ticket, from sys_journal_field. Best effort: a missing ACL just means no previews.
async function attachPreviews(settings, tickets) {
  const byId = new Map();
  for (const t of tickets) if (SYS_ID.test(t.sysId)) byId.set(t.sysId, t);
  const ids = [...byId.keys()];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));
  try {
    const pages = await Promise.all(chunks.map(c => api(settings, 'sys_journal_field', {
      sysparm_query: `element_idIN${c.join(',')}^elementINcomments,work_notes^ORDERBYDESCsys_created_on`,
      sysparm_fields: 'element_id,element,value,sys_created_by,sys_created_on',
      sysparm_limit: '300',
    })));
    for (const row of pages.flat()) {
      const t = byId.get(rv(row.element_id));
      if (!t || t.preview) continue;
      const e = journalEntry(row);
      t.preview = { kind: e.kind, by: e.by, at: e.at, text: cleanText(e.text, 160) };
    }
  } catch (e) {
    if (e instanceof AuthError) throw e;
  }
}

// ---- Ticket detail and changes (single record, run from the background worker) ---------------

const DETAIL_FIELDS = 'sys_id,number,short_description,description,state,priority,hold_reason,assigned_to,assignment_group,' +
  'caller_id,requested_for,requested_by,opened_by,business_service,cat_item,risk,type,sys_created_on,sys_updated_on';

function tableFor(kind) {
  if (kind === 'approval') return 'sysapproval_approver';
  if (!KINDS[kind]) throw new Error('Unknown ticket type.');
  return KINDS[kind].table;
}

function checkId(sysId) {
  if (!SYS_ID.test(sysId || '')) throw new Error('Invalid ticket id.');
  return sysId;
}

async function fetchJournal(settings, sysId) {
  try {
    const rows = await api(settings, 'sys_journal_field', {
      sysparm_query: `element_id=${sysId}^elementINcomments,work_notes^ORDERBYDESCsys_created_on`,
      sysparm_fields: 'element,value,sys_created_by,sys_created_on',
      sysparm_limit: '50',
    });
    return { entries: rows.map(journalEntry), unavailable: false };
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return { entries: [], unavailable: true };
  }
}

async function fetchSlaFor(settings, sysId) {
  try {
    const rows = await api(settings, 'task_sla', {
      sysparm_query: `task=${sysId}^active=true`,
      sysparm_fields: 'sla,stage,has_breached,business_percentage',
      sysparm_limit: '10',
    });
    return rows.map(r => ({
      name: dv(r.sla), stage: dv(r.stage),
      pct: Math.round(parseFloat(rv(r.business_percentage)) || 0),
      breached: rv(r.has_breached) === 'true',
    }));
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return [];
  }
}

const first = (...vals) => vals.find(Boolean) || '';

export async function fetchDetail(settings, kind, sysId) {
  checkId(sysId);
  const table = tableFor(kind);
  if (kind === 'approval') {
    const raw = await call(settings, `/api/now/table/${table}/${sysId}`, {
      params: { ...DISPLAY, sysparm_fields: 'sys_id,sysapproval,sysapproval.short_description,sysapproval.description,sysapproval.priority,sysapproval.state,state,comments,sys_created_on,sys_updated_on' },
    });
    return {
      kind, sysId, number: dv(raw.sysapproval),
      title: dv(raw['sysapproval.short_description']) || 'Approval requested',
      state: dv(raw.state), priority: dv(raw['sysapproval.priority']),
      description: dv(raw['sysapproval.description']),
      fields: [['Item', dv(raw.sysapproval)], ['Item state', dv(raw['sysapproval.state'])], ['Requested', utc(raw.sys_created_on)]].filter(f => f[1]),
      journal: { entries: [], unavailable: false }, slas: [],
    };
  }
  const [raw, journal, slas] = await Promise.all([
    call(settings, `/api/now/table/${table}/${sysId}`, { params: { ...DISPLAY, sysparm_fields: DETAIL_FIELDS } }),
    fetchJournal(settings, sysId),
    fetchSlaFor(settings, sysId),
  ]);
  return {
    kind, sysId, number: dv(raw.number), title: dv(raw.short_description),
    state: dv(raw.state), priority: dv(raw.priority), holdReason: dv(raw.hold_reason),
    description: dv(raw.description),
    fields: [
      ['Requester', first(dv(raw.caller_id), dv(raw.requested_for), dv(raw.requested_by))],
      ['Opened by', dv(raw.opened_by)],
      ['Assigned to', dv(raw.assigned_to)],
      ['Group', dv(raw.assignment_group)],
      ['Service', first(dv(raw.business_service), dv(raw.cat_item))],
      ['Type / risk', [dv(raw.type), dv(raw.risk)].filter(Boolean).join(' / ')],
      ['Created', utc(raw.sys_created_on)],
      ['Updated', utc(raw.sys_updated_on)],
    ].filter(f => f[1]),
    journal, slas,
    assignedToId: rv(raw.assigned_to),
    assignedTo: dv(raw.assigned_to),
  };
}

const NOTE_MAX = 8000;

async function patch(settings, table, sysId, body) {
  return call(settings, `/api/now/table/${table}/${sysId}`, {
    method: 'PATCH', body, params: { ...DISPLAY, sysparm_fields: 'sys_id,state,assigned_to,sys_updated_on' },
  });
}

export async function postNote(settings, kind, sysId, field, text) {
  checkId(sysId);
  if (kind === 'approval') throw new Error('Use approve or reject for approvals.');
  if (field !== 'comments' && field !== 'work_notes') throw new Error('Unknown note type.');
  const body = String(text || '').trim();
  if (!body) throw new Error('Write something first.');
  if (body.length > NOTE_MAX) throw new Error(`Too long (${body.length} of ${NOTE_MAX} characters).`);
  await patch(settings, tableFor(kind), sysId, { [field]: body });
}

export async function assignToMe(settings, kind, sysId, meId) {
  checkId(sysId);
  if (kind === 'approval') throw new Error('Approvals cannot be assigned.');
  if (!SYS_ID.test(meId || '')) throw new Error('Could not work out your ServiceNow user. Refresh and try again.');
  const res = await patch(settings, tableFor(kind), sysId, { assigned_to: meId });
  if (rv(res && res.assigned_to) !== meId) throw new Error('ServiceNow accepted the request but did not assign the ticket to you.');
}

export async function decideApproval(settings, sysId, decision, comment) {
  checkId(sysId);
  if (decision !== 'approved' && decision !== 'rejected') throw new Error('Unknown decision.');
  const body = { state: decision };
  const text = String(comment || '').trim();
  if (decision === 'rejected' && !text) throw new Error('Add a reason before rejecting.');
  if (text) body.comments = text.slice(0, NOTE_MAX);
  const res = await patch(settings, 'sysapproval_approver', sysId, body);
  if (rv(res && res.state) !== decision) throw new Error('ServiceNow did not record the decision.');
}
