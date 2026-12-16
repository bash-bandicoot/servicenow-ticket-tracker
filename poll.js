import { getSettings, fetchAll, fetchState, AuthError } from './snow.js';

export const ALARM = 'poll';

const DEFAULT_INTERVAL_MIN = 5;
const TITLE_PREFIX = 'Ticket Tracker for ServiceNow';
const COLOR = { ok: '#76b900', alert: '#d93025', signedOut: '#888888' };

export async function schedule() {
  const settings = await getSettings();
  const period = Math.max(1, Number(settings.intervalMin) || DEFAULT_INTERVAL_MIN);
  await chrome.alarms.clear(ALARM);
  // The first check follows a few seconds after (re)scheduling; after that it repeats every `period` minutes.
  chrome.alarms.create(ALARM, { delayInMinutes: 0.1, periodInMinutes: period });
}

function showBadge(text, color, tooltip) {
  const { action } = chrome;
  action.setBadgeText({ text });
  action.setBadgeBackgroundColor({ color });
  action.setTitle({ title: tooltip });
}

function notify(id, title, message) {
  const options = { type: 'basic', iconUrl: 'icons/icon128.png', title, message };
  chrome.notifications.create(id, options);
}

const describe = t => `${t.number}: ${t.title}`;
const isBreached = t => t.sla === 'breached';

async function recordFailure(error) {
  const signedOut = error instanceof AuthError;
  showBadge(signedOut ? '?' : '!', signedOut ? COLOR.signedOut : COLOR.alert, `${TITLE_PREFIX}: ${error.message}`);
  await chrome.storage.local.set({ error: error.message, authError: signedOut });
}

function showCounts(data) {
  const waiting = data.assigned.length + data.approvals.length;
  const late = data.assigned.filter(isBreached).length;
  const lateNote = late ? ` (${late} SLA breached)` : '';
  const tooltip = `${data.assigned.length} assigned${lateNote}, ${data.approvals.length} approval(s), ${data.raised.length} raised by you`;
  showBadge(waiting ? String(waiting) : '', late ? COLOR.alert : COLOR.ok, tooltip);
}

// Compares the new result with the previous one and raises a notification for each thing that is new.
async function announce(settings, before, data) {
  const known = new Set([...before.assigned, ...before.approvals].map(t => t.id));
  for (const t of data.assigned) {
    if (!known.has(t.id)) notify(t.url, `${t.tag} assigned to you`, describe(t));
  }
  for (const t of data.approvals) {
    if (!known.has(t.id)) notify(t.url, 'Approval requested', describe(t));
  }
  const alreadyLate = new Set(before.assigned.filter(isBreached).map(t => t.id));
  for (const t of data.assigned) {
    if (isBreached(t) && !alreadyLate.has(t.id)) notify(t.url, `${t.tag} SLA breached`, describe(t));
  }

  // A ticket you raised that is no longer listed has left the open states: look up what became of it.
  const stillListed = new Set([...data.assigned, ...data.raised].map(t => t.id));
  for (const t of before.raised.filter(r => !stillListed.has(r.id))) {
    const state = await fetchState(settings, t).catch(() => 'Closed');
    notify(t.url, `Your ${t.tag} is ${state.toLowerCase()}`, describe(t));
  }
}

export async function poll() {
  const settings = await getSettings();
  const stored = await chrome.storage.local.get('data');
  const before = stored.data;

  let data;
  try {
    data = await fetchAll(settings);
  } catch (error) {
    await recordFailure(error);
    return;
  }

  await chrome.storage.local.set({ data, error: '', authError: false, fetchedAt: Date.now() });
  showCounts(data);
  if (before && settings.notify) await announce(settings, before, data);
}
