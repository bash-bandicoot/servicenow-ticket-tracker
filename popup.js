import { mountSettingsForm } from './settings.js';
import { mountList, refreshData } from './list.js';
import { mountDetail } from './detail.js';
import { getSettings } from './snow.js';

const THEMES = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: 'Theme: match system', light: 'Theme: light', dark: 'Theme: dark' };
const THEME_ICON = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};

function savedTheme() {
  try {
    const t = localStorage.getItem('snow-theme');
    return THEMES.includes(t) ? t : 'auto';
  } catch {
    return 'auto';
  }
}

function applyTheme(theme) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const btn = document.getElementById('theme');
  btn.innerHTML = THEME_ICON[theme];
  btn.title = btn.ariaLabel = THEME_LABEL[theme];
}

let theme = savedTheme();
applyTheme(theme);
document.getElementById('theme').onclick = () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  try { localStorage.setItem('snow-theme', theme); } catch {}
  applyTheme(theme);
};

// ---- Views: the list, one ticket, or settings. Everything happens inside the popup. -----------------

const $ = id => document.getElementById(id);
const VIEWS = {
  list: ['tabs', 'filters', 'list', 'brand', 'refresh', 'theme', 'settings'],
  detail: ['detailHead', 'dOpen', 'refresh', 'pBody'], // the composer shows itself once a ticket has loaded
  settings: ['prefsHead', 'prefsForm'],
};
const ALL = [...new Set(Object.values(VIEWS).flat())];
let view = 'list';

function showView(next) {
  view = next;
  document.body.dataset.view = next;
  const shown = new Set(VIEWS[next]);
  for (const id of ALL) $(id).hidden = !shown.has(id);
  $('settings').setAttribute('aria-pressed', String(next === 'settings'));
}

const detail = mountDetail({ bodyEl: $('pBody'), composerEl: $('composer') });

function openDetail(t) {
  $('dTitle').textContent = t.number || 'Ticket';
  $('dOpen').href = t.url;
  detail.open(t);
  showView('detail');
}

function backToList() {
  detail.close();
  showView('list');
}

const list = mountList({
  tabsEl: $('tabs'),
  filtersEl: $('filters'),
  listEl: $('list'),
  errorEl: $('banner'),
  updatedEl: $('syncNote'),
  onOpen: openDetail,
});

// Links open in background tabs so the popup stays put while you work down the list.
function openInBackground(event) {
  if (event.button > 1) return; // left and middle buttons only
  const anchor = event.target.closest('a[href^="http"]');
  if (!anchor) return;
  event.preventDefault();
  chrome.tabs.create({ active: false, url: anchor.href });
}
for (const type of ['click', 'auxclick']) document.addEventListener(type, openInBackground);

const refreshBtn = $('refresh');
refreshBtn.onclick = () => (view === 'detail' ? detail.reload() : refreshData(refreshBtn));
let settingsMounted = false;

async function openSettings() {
  const form = $('prefsForm');
  if (!settingsMounted) {
    settingsMounted = true;
    await mountSettingsForm(form, () => setTimeout(() => view === 'settings' && closeSettings(), 900));
  }
  showView('settings');
  form.elements.instance.focus();
}

function closeSettings() {
  showView('list');
  list.focusTab();
}

$('settings').onclick = () => (view === 'settings' ? closeSettings() : openSettings());
$('back').onclick = closeSettings;
$('dBack').onclick = backToList;
// Escape steps back one level: settings and ticket detail return to the list. It is left alone while a
// comment is being typed, where it should not throw the draft away.
function goBackOnEscape(event) {
  if (event.key !== 'Escape') return;
  const typing = document.activeElement.matches('textarea');
  if (view === 'settings') closeSettings();
  else if (view === 'detail' && !typing) backToList();
  else return;
  event.preventDefault();
}
document.addEventListener('keydown', goBackOnEscape);

showView('list');
list.refreshIfStale(refreshBtn);
getSettings().then(s => { if (!s.instance) openSettings(); }); // first run: ask for the ServiceNow URL
