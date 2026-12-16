// Ticket tabs and list, shared by the toolbar popup and the side panel.
import { getSettings, listUrl, QUERIES, compareTickets } from './snow.js';

const TABS = [
  { id: 'assigned', label: 'Assigned to me', list: d => d.assigned, q: d => QUERIES.assigned(d) },
  { id: 'queue', label: 'Group queue', list: d => d.queue || [], q: d => QUERIES.queue(d.groups), group: true },
  { id: 'raised', label: 'Raised by me', list: d => d.raised, q: d => QUERIES.raised(d) },
  { id: 'reply', label: 'Needs reply', list: d => d.reply || [], q: d => QUERIES.reply(d) },
  { id: 'approvals', label: 'Approvals', list: d => d.approvals, q: d => QUERIES.approvals(d), approval: true },
];

const EMPTY = {
  assigned: ['Nothing assigned', 'No open incidents, requests, or changes are assigned to you.'],
  queue: ['Queue is empty', 'No unassigned tickets in your groups.'],
  reply: ['Nothing waiting', 'Tickets you raised that are waiting on information from you show up here.'],
  raised: ['Nothing open', 'Tickets you opened or requested show up here.'],
  approvals: ['No approvals waiting', 'Approval requests for you show up here.'],
};

// Ticket types, in filter-bar order. Approvals are filtered by the prefix of the record they ask about.
const TYPES = ['INC', 'RITM', 'CHG', 'SCTASK', 'CTASK', 'PRB'];
const typeOf = t => (t.kind === 'approval' ? ((t.number || '').match(/^[A-Z]+/) || [''])[0] : t.tag);

const EMPTY_ALL = ['Nothing open', 'There are no open tickets in your groups.'];

// Icons are Lucide's (see THIRD-PARTY-NOTICES.md). The stroke styling is the .ico class in popup.css.
const iconMarkup = shapes => `<svg viewBox="0 0 24 24" class="ico" aria-hidden="true">${shapes}</svg>`;
const ICON_CHECK = iconMarkup('<circle cx="12" cy="12" r="10"/><path d="m16 9-5.5 5.5L8 12"/>');
const ICON_EXTERNAL = iconMarkup('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');

export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function link(cls, href, text) {
  const a = el('a', cls, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function icon(svg) {
  const s = el('span');
  s.innerHTML = svg;
  return s.firstChild;
}

// Compact age such as "now", "5m", "3h" or "2d", with a colour class: up to a day old is fresh, up to
// three days warns, and anything older is stale.
export function ago(iso) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return { text: 'now', cls: 'fresh' };
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  const [text, wholeDays] = mins < 60 ? [`${mins}m`, 0] : hours < 24 ? [`${hours}h`, 0] : [`${days}d`, days];
  return { text, cls: wholeDays <= 1 ? 'fresh' : wholeDays <= 3 ? 'warn' : 'stale' };
}

// A <time> element showing the age, with the exact moment as its tooltip.
function ageElement(iso) {
  if (!iso) return el('time', 'when'); // no usable timestamp: keep the column, show nothing
  const age = ago(iso);
  const node = el('time', 'when ' + age.cls, age.text);
  node.dateTime = iso;
  node.title = new Date(iso).toLocaleString();
  return node;
}

// The full title is only worth a tooltip when the row has cut it short.
function tooltipWhenTruncated(node, fullText) {
  node.onmouseenter = () => {
    if (node.scrollWidth > node.clientWidth) node.title = fullText;
    else node.removeAttribute('title');
  };
}

function emptyState(heading, detail) {
  const box = el('div', 'empty');
  box.append(icon(ICON_CHECK), el('strong', null, heading), el('span', null, detail));
  return box;
}

function updatedLabel(fetchedAt) {
  if (!fetchedAt) return '';
  const { text } = ago(new Date(fetchedAt).toISOString());
  return text === 'now' ? 'Updated just now' : `Updated ${text} ago`;
}

const countLabel = n => (!n ? '' : n > 99 ? '99+' : String(n));
const STALE_AFTER_MS = 60_000;

function previewLine(t) {
  const line = el('div', 'preview');
  const pv = t.preview;
  if (!pv || !pv.text) return line;
  const when = pv.at ? ' · ' + ago(pv.at).text : '';
  line.append(el('span', 'pv-kind' + (pv.kind === 'work_notes' ? ' internal' : ''), pv.kind === 'work_notes' ? 'Work note' : 'Comment'));
  line.append(el('span', 'pv-text', `${pv.by ? pv.by + ': ' : ''}${pv.text}`), el('span', 'pv-when', when));
  line.title = pv.text;
  return line;
}

// Placeholder rows shown until the first result arrives. The title bar's width varies a little per row.
function skeleton() {
  const rows = [];
  for (let i = 0; i < 8; i++) {
    const titleWidth = `${40 + ((i * 17) % 40)}%`;
    const row = el('div', 'row skeleton');
    for (const width of ['44px', titleWidth, '84px', '84px', '24px']) {
      const bone = el('div', 'bone');
      bone.style.width = width;
      row.append(bone);
    }
    rows.push(row);
  }
  return rows;
}

// Asks the background worker to poll now; used by the refresh buttons.
export async function refreshData(btn) {
  const showError = message => chrome.storage.local.set({ error: message });
  btn.classList.add('spin');
  btn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'poll' });
    if (res && !res.ok) await showError(res.error);
  } catch (e) {
    await showError(e.message);
  } finally {
    btn.classList.remove('spin');
    btn.disabled = false;
  }
}

/**
 * Builds the tabs once and keeps them, the list, the error box and the "Updated" label in sync with
 * chrome.storage. `onOpen(ticket)` runs on a plain click; Ctrl/Cmd/middle click opens ServiceNow instead.
 */
export function mountList({ tabsEl, filtersEl, listEl, errorEl, updatedEl, onOpen }) {
  let activeTab = localStorage.getItem('snow-tab') || 'assigned';
  if (!TABS.some(t => t.id === activeTab)) activeTab = 'assigned';
  let settings = null;
  let current = null;
  let filters = {};
  try { filters = JSON.parse(localStorage.getItem('snow-filters') || '{}') || {}; } catch {}
  const activeFilter = () => filters[activeTab] || 'all';
  // Group queue scope: only tickets nobody owns yet, or everything open in your groups.
  let queueScope = localStorage.getItem('snow-queue-scope') === 'all' ? 'all' : 'unassigned';
  const itemsFor = tab => {
    if (!current) return [];
    return tab.id === 'queue' && queueScope === 'all' ? current.queueAll || [] : tab.list(current);
  };

  const currentTab = () => TABS.find(t => t.id === activeTab) || TABS[0];

  // Tabs are created once and updated in place; rebuilding them on every switch made them flicker.
  function buildTab(def) {
    const button = el('button', 'tab', def.label);
    Object.assign(button, { type: 'button', id: 'tab-' + def.id, onclick: () => select(def.id) });
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', listEl.id);
    button.append(el('span', 'count'));
    return button;
  }
  tabsEl.append(...TABS.map(buildTab));

  // Filter bar: built once with a fixed set of chips (empty types are dimmed), so tab switches never reflow.
  for (const type of ['all', ...TYPES]) {
    const b = el('button', 'fchip');
    b.type = 'button';
    b.dataset.type = type;
    b.append(el('span', null, type === 'all' ? 'All' : type), el('span', 'fcount'));
    b.onclick = () => {
      const next = activeFilter() === type ? 'all' : type;
      filters = { ...filters, [activeTab]: next };
      try { localStorage.setItem('snow-filters', JSON.stringify(filters)); } catch {}
      updateFilters();
      renderList(false);
    };
    filtersEl.append(b);
  }

  const scopeEl = el('div', 'scope');
  scopeEl.setAttribute('role', 'group');
  scopeEl.setAttribute('aria-label', 'Group queue scope');
  for (const [value, label] of [['unassigned', 'Unassigned'], ['all', 'Everyone']]) {
    const b = el('button', 'scope-btn');
    b.type = 'button';
    b.dataset.scope = value;
    b.append(el('span', null, label), el('span', 'fcount'));
    b.onclick = () => {
      queueScope = value;
      try { localStorage.setItem('snow-queue-scope', value); } catch {}
      updateFilters();
      renderList(false);
    };
    scopeEl.append(b);
  }
  filtersEl.append(scopeEl);

  function updateFilters() {
    const tab = currentTab();
    const items = itemsFor(tab);
    const counts = {};
    for (const t of items) counts[typeOf(t)] = (counts[typeOf(t)] || 0) + 1;
    let f = activeFilter();
    if (f !== 'all' && !counts[f]) f = 'all'; // the chosen type is empty in this tab: fall back to everything
    for (const b of filtersEl.querySelectorAll('.fchip')) {
      const type = b.dataset.type;
      const n = type === 'all' ? items.length : counts[type] || 0;
      b.querySelector('.fcount').textContent = n ? String(n) : '';
      b.disabled = type !== 'all' && !n;
      b.setAttribute('aria-pressed', String(type === f));
    }
    // The scope switch only applies to the Group queue; hidden (not removed) elsewhere so nothing shifts.
    scopeEl.style.visibility = tab.id === 'queue' ? 'visible' : 'hidden';
    for (const b of scopeEl.children) {
      b.setAttribute('aria-pressed', String(b.dataset.scope === queueScope));
      b.querySelector('.fcount').textContent = current ? String((b.dataset.scope === 'all' ? current.queueAll || [] : current.queue || []).length) : '';
    }
  }

  function updateTabs() {
    for (const t of TABS) {
      const btn = tabsEl.querySelector('#tab-' + t.id);
      const isActive = t.id === activeTab;
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.tabIndex = isActive ? 0 : -1;
      btn.querySelector('.count').textContent = countLabel(current ? t.list(current).length : 0);
    }
    listEl.setAttribute('aria-labelledby', 'tab-' + activeTab);
    updateFilters();
  }

  function select(id, focus, animate = true) {
    activeTab = id;
    localStorage.setItem('snow-tab', id);
    updateTabs();
    renderList(animate);
    if (focus) tabsEl.querySelector('#tab-' + id).focus();
  }

  // Arrow keys move between tabs and wrap around; Home and End jump to the first and last.
  tabsEl.addEventListener('keydown', e => {
    const pos = TABS.findIndex(t => t.id === activeTab);
    const target = { ArrowRight: pos + 1, ArrowLeft: pos - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (target === undefined) return;
    select(TABS[(target + TABS.length) % TABS.length].id, true);
    e.preventDefault();
  });

  function row(t, tab) {
    const r = el('article', 'row');
    r.classList.add('k-' + t.tag);
    r.append(link('repo', t.url, t.tag));

    const main = el('div', 'main');
    const line = el('div', 'line');
    const title = link('title', t.url, t.title || t.number);
    tooltipWhenTruncated(title, t.title);
    title.addEventListener('click', e => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      onOpen(t);
    });
    line.append(title);
    const p = (t.priority || '').charAt(0);
    if (p === '1' || p === '2') line.append(el('span', 'tag tag-bad', 'P' + p));
    if (t.sla === 'breached') line.append(el('span', 'tag tag-bad', 'SLA breached'));
    else if (t.sla === 'risk') line.append(el('span', 'tag', 'SLA ' + t.slaPct + '%'));
    main.append(line, previewLine(t));
    r.append(main);

    const meta = tab.approval ? '' : tab.group ? (queueScope === 'all' ? t.assignedTo || 'Unassigned' : t.group) : t.state;
    r.append(el('span', 'author', meta));

    r.append(el('span', 'iid', t.number), ageElement(t.updatedAt || t.createdAt));
    return r;
  }

  function moreLink(tab) {
    const capped = current && (current.capped || []).length;
    const a = link('more', '#', capped ? 'Showing the first 500 per type \u00b7 More on ServiceNow' : 'More on ServiceNow');
    a.append(icon(ICON_EXTERNAL));
    if (settings) {
      const q = tab.id === 'queue' && queueScope === 'all' ? QUERIES.queueAll((current || {}).groups) : tab.q(current || {});
      a.href = listUrl(settings, q.query, q.table);
    }
    return a;
  }

  function renderList(animate = false) {
    listEl.classList.toggle('enter', animate);
    const tab = currentTab();
    if (!current) { listEl.replaceChildren(...skeleton()); return; }
    const all = itemsFor(tab);
    const f = activeFilter();
    const items = (f === 'all' || !all.some(t => typeOf(t) === f) ? all : all.filter(t => typeOf(t) === f)).slice().sort(compareTickets);
    if (!items.length) {
      const [head, sub] = tab.id === 'queue' && queueScope === 'all' ? EMPTY_ALL : EMPTY[tab.id];
      listEl.replaceChildren(emptyState(head, sub), moreLink(tab));
      return;
    }
    listEl.replaceChildren(...items.map(t => row(t, tab)), moreLink(tab));
    listEl.scrollTop = 0;
  }

  async function render() {
    const { data, error, fetchedAt } = await chrome.storage.local.get(['data', 'error', 'fetchedAt']);
    errorEl.hidden = !error;
    if (error) {
      errorEl.replaceChildren(el('span', null, error));
      if (settings && settings.instance) {
        const a = el('a', null, 'Open ServiceNow');
        a.href = settings.instance;
        a.target = '_blank';
        a.rel = 'noopener';
        errorEl.append(a);
      }
    }
    updatedEl.textContent = updatedLabel(fetchedAt);
    current = data || null;
    updateTabs();
    renderList();
  }

  // Redraw whenever the background poll stores a new result or error.
  function onStorageChange(changes, area) {
    if (area === 'local' && ('data' in changes || 'error' in changes)) render();
  }
  chrome.storage.onChanged.addListener(onStorageChange);
  getSettings().then(s => { settings = s; renderList(); });

  updateTabs();
  render();

  return {
    render,
    focusTab: () => tabsEl.querySelector('#tab-' + activeTab).focus(),
    // Fetch when nothing has been loaded for a minute, so opening the UI is never stale.
    async refreshIfStale(btn) {
      const stored = await chrome.storage.local.get(['data', 'fetchedAt']);
      const age = Date.now() - (stored.fetchedAt || 0);
      if (!stored.data || age > STALE_AFTER_MS) refreshData(btn);
    },
  };
}
