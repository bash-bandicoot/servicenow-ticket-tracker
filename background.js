import { schedule, poll, ALARM } from './poll.js';
import { checkSession, getSettings, fetchDetail, postNote, assignToMe, decideApproval } from './snow.js';

// First install: open the settings page so the ServiceNow URL can be entered.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  schedule();
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// The alarm outlives the worker but not a browser restart, so arm it again at startup.
chrome.runtime.onStartup.addListener(() => schedule());
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === ALARM) poll();
});

// While signed out, a ServiceNow tab finishing a load (the sign-in redirect landing) retries at once instead of
// waiting for the next alarm. At most once per 15 seconds.
let lastRetry = 0;
chrome.tabs.onUpdated.addListener(async (_id, change, tab) => {
  if (change.status !== 'complete' || !tab.url || Date.now() - lastRetry < 15000) return;
  const { authError } = await chrome.storage.local.get('authError');
  if (!authError) return;
  try {
    if (new URL(tab.url).origin !== new URL((await getSettings()).instance).origin) return;
  } catch { return; }
  lastRetry = Date.now();
  poll().catch(() => {});
});

// A notification's id is the ticket's address, so a click opens that ticket.
chrome.notifications.onClicked.addListener(notificationId => {
  if (/^https?:/.test(notificationId)) chrome.tabs.create({ url: notificationId });
  chrome.notifications.clear(notificationId);
});

// Popup, panel and settings ask the worker to talk to ServiceNow, so requests never run in a page context.
// Writes always come from an explicit click plus a confirm step in the panel.
const HANDLERS = {
  poll: () => poll(),
  reschedule: () => schedule(),
  check: m => checkSession(m.settings),
  detail: async m => fetchDetail(await getSettings(), m.kind, m.sysId),
  note: async m => { await postNote(await getSettings(), m.kind, m.sysId, m.field, m.text); poll().catch(() => {}); },
  assign: async m => { await assignToMe(await getSettings(), m.kind, m.sysId, m.meId); poll().catch(() => {}); },
  decide: async m => { await decideApproval(await getSettings(), m.sysId, m.decision, m.comment); poll().catch(() => {}); },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const run = sender.id === chrome.runtime.id && Object.hasOwn(HANDLERS, msg && msg.type) ? HANDLERS[msg.type] : null;
  if (!run) return false;
  Promise.resolve().then(() => run(msg)).then(data => reply({ ok: true, data }), e => reply({ ok: false, error: e.message }));
  return true;
});
