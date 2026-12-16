// Ticket detail and actions, shown inside the popup in place of the list.
// Every ServiceNow call goes through the background worker, and every change needs an explicit confirm click.
import { el } from './list.js';

const send = msg => chrome.runtime.sendMessage(msg).then(r => r || { ok: false, error: 'No response from the extension worker.' }, e => ({ ok: false, error: e.message }));
const when = iso => (iso ? new Date(iso).toLocaleString() : '');
const CHIP = { INC: ['--danger-bg', '--danger-text'], RITM: ['--info-bg', '--info-text'], CHG: ['--warning-bg', '--warning-text'], APR: ['--success-bg', '--success-text'], SCTASK: ['--info-bg', '--info-text'], CTASK: ['--warning-bg', '--warning-text'], PRB: ['--emphasis', '--text'] };
const chip = (text, cls = 'chip plain') => el('span', cls, text);

/** `bodyEl` holds the read-only view, `composerEl` the comment / assign / approve controls. */
export function mountDetail({ bodyEl, composerEl }) {
  let selected = null; // the ticket row that was opened
  let detail = null;
  let meId = '';

  async function open(ticket) {
    selected = ticket;
    const store = await chrome.storage.local.get('data');
    meId = (store.data && store.data.meId) || '';
    return load();
  }

  function close() {
    selected = null;
    detail = null;
    composerEl.hidden = true;
    bodyEl.replaceChildren();
  }

  function showEmpty(head, sub) {
    composerEl.hidden = true;
    const box = el('div', 'empty');
    box.append(el('strong', null, head), el('span', null, sub));
    bodyEl.replaceChildren(box);
  }

  async function load() {
    if (!selected) return;
    const want = selected.id;
    composerEl.hidden = true;
    bodyEl.replaceChildren(el('div', 'note', 'Loading…'));
    const res = await send({ type: 'detail', kind: selected.kind, sysId: selected.sysId });
    if (!selected || selected.id !== want) return; // closed or another ticket opened meanwhile
    if (!res.ok) return showEmpty('Could not load this ticket', res.error);
    detail = res.data;
    render();
  }

  function render() {
    const d = detail;
    bodyEl.replaceChildren();

    const chips = el('div', 'chips');
    const c = el('span', 'chip', selected.tag);
    const [bg, fg] = CHIP[selected.tag] || [];
    if (bg) { c.style.setProperty('--chip-bg', `var(${bg})`); c.style.setProperty('--chip-fg', `var(${fg})`); }
    chips.append(c);
    if (d.state) chips.append(chip(d.state));
    if (d.holdReason) chips.append(chip(d.holdReason, 'chip warn'));
    const p = (d.priority || '').charAt(0);
    if (d.priority) chips.append(chip(d.priority, p === '1' || p === '2' ? 'chip bad' : 'chip plain'));
    for (const s of d.slas || []) chips.append(chip(`${s.name || 'SLA'} ${s.pct}%`, s.breached || s.pct >= 100 ? 'chip bad' : s.pct >= 75 ? 'chip warn' : 'chip plain'));
    bodyEl.append(chips, el('h2', 'ticket-title', d.title || d.number));

    // Two columns in the popup: facts on the left, activity on the right.
    const grid = el('div', 'dgrid');
    const left = el('div', 'dcol');
    const right = el('div', 'dcol');

    if (d.fields.length) {
      const dl = el('dl', 'meta');
      for (const [k, v] of d.fields) {
        dl.append(el('dt', null, k), el('dd', null, /^\d{4}-\d\d-\d\dT/.test(v) ? when(v) : v));
      }
      left.append(dl);
    }
    if (d.description) {
      const sec = el('section');
      sec.append(el('div', 'section-title', 'Description'), el('div', 'text-block', d.description));
      left.append(sec);
    }

    if (selected.kind === 'approval') {
      right.append(el('div', 'note', 'This is an approval request. Open the item in ServiceNow for its full history.'));
    } else {
      const n = d.journal.entries.length;
      const sec = el('section');
      sec.append(el('div', 'section-title', `Activity (${n}${n === 50 ? '+' : ''})`));
      if (d.journal.unavailable) {
        sec.append(el('div', 'note', 'Comments and work notes are not readable through the API for your account. Use Open in ServiceNow.'));
      } else if (!n) {
        sec.append(el('div', 'note', 'No comments or work notes yet.'));
      } else {
        const list = el('div', 'entries');
        for (const e of d.journal.entries) {
          const internal = e.kind === 'work_notes';
          const item = el('article', 'entry' + (internal ? ' internal' : ''));
          const head = el('div', 'entry-head');
          head.append(el('span', 'entry-kind', internal ? 'Work note' : 'Comment'), el('span', null, e.by), el('span', null, when(e.at)));
          item.append(head, el('div', 'entry-body', e.text));
          list.append(item);
        }
        sec.append(list);
      }
      right.append(sec);
    }
    grid.append(left, right);
    bodyEl.append(grid);
    buildComposer();
  }

  // ---- Composer: comment / work note / assign / approve / reject ------------------------------

  // Drafts are kept per ticket id. The id is passed in, never read from `selected`, because a write can finish
  // after the user has moved on to another ticket.
  const draftKey = id => 'snow-draft:' + id;
  const getDraft = id => { try { return localStorage.getItem(draftKey(id)) || ''; } catch { return ''; } };
  const setDraft = (id, text) => { try { text ? localStorage.setItem(draftKey(id), text) : localStorage.removeItem(draftKey(id)); } catch {} };

  function setStatus(text, kind) {
    const s = composerEl.querySelector('.status-line');
    if (!s) return;
    s.textContent = text || '';
    s.className = 'status-line' + (kind ? ' ' + kind : '');
  }

  function buildComposer() {
    const box = composerEl;
    box.hidden = false;
    box.replaceChildren();
    const ticket = selected; // this composer belongs to one ticket, whatever is open later
    const isCurrent = () => selected !== null && selected.id === ticket.id;
    let busy = false;
    const approval = ticket.kind === 'approval';

    let seg = null;
    if (!approval) {
      seg = el('div', 'seg');
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', 'Note type');
      for (const [value, label, on] of [['comments', 'Comment', true], ['work_notes', 'Work note', false]]) {
        const l = el('label');
        const i = el('input');
        i.type = 'radio'; i.name = 'notetype'; i.value = value; i.checked = on;
        l.append(i, el('span', null, label));
        seg.append(l);
      }
    }

    const hint = el('div', 'hint-line');
    const ta = el('textarea');
    ta.value = getDraft(ticket.id);
    ta.placeholder = approval ? 'Comment (required to reject)' : 'Write a comment or work note…';
    ta.setAttribute('aria-label', ta.placeholder);
    const noteType = () => (box.querySelector('input[name="notetype"]:checked') || {}).value || 'comments';
    const updateHint = () => {
      hint.textContent = approval ? '' : noteType() === 'comments' ? 'Comment: visible to the requester.' : 'Work note: internal, not shown to the requester.';
    };
    const confirmBar = el('div', 'confirm');
    confirmBar.hidden = true;
    const status = el('div', 'status-line');
    status.setAttribute('role', 'status');

    const row = el('div', 'btn-row');
    const buttons = [];
    const add = (label, cls, onClick) => {
      const b = el('button', 'btn ' + cls, label);
      b.type = 'button';
      b.onclick = onClick;
      row.append(b);
      buttons.push(b);
      return b;
    };

    let postBtn = null;
    if (approval) {
      add('Approve', 'primary', () => ask(`Approve ${ticket.number}?`, 'Approve', () => send({ type: 'decide', sysId: ticket.sysId, decision: 'approved', comment: ta.value }), 'Approved.'));
      add('Reject', 'danger', () => {
        if (!ta.value.trim()) return setStatus('Add a reason before rejecting.', 'bad');
        ask(`Reject ${ticket.number} with this reason?`, 'Reject', () => send({ type: 'decide', sysId: ticket.sysId, decision: 'rejected', comment: ta.value }), 'Rejected.');
      });
    } else {
      postBtn = add('Post', 'primary', () => {
        const t = noteType();
        ask(t === 'comments' ? 'Post this comment? The requester can see it.' : 'Add this internal work note?', 'Post',
          () => send({ type: 'note', kind: ticket.kind, sysId: ticket.sysId, field: t, text: ta.value }),
          t === 'comments' ? 'Comment posted.' : 'Work note added.');
      });
      // Who owns it decides the button: nothing to do if it is already yours, a take-over if it is someone else's.
      const owner = detail.assignedToId || '';
      if (owner && meId && owner === meId) {
        row.append(el('span', 'note', 'Assigned to you'));
      } else {
        const label = owner ? `Take over from ${detail.assignedTo || 'current assignee'}` : 'Assign to me';
        const question = owner ? `This ticket is assigned to ${detail.assignedTo || 'someone else'}. Take it over?` : 'Assign this ticket to you?';
        add(label, '', () => {
          if (!meId) return setStatus('Could not work out your ServiceNow user yet. Reload and try again.', 'bad');
          ask(question, owner ? 'Take over' : 'Assign', () => send({ type: 'assign', kind: ticket.kind, sysId: ticket.sysId, meId }), owner ? 'Ticket is now assigned to you.' : 'Assigned to you.');
        });
      }
    }

    const sync = () => { if (postBtn) postBtn.disabled = busy || !ta.value.trim(); };
    ta.addEventListener('input', () => { setDraft(ticket.id, ta.value); sync(); });
    if (seg) seg.addEventListener('change', updateHint);
    updateHint();
    sync();

    // Confirm step: nothing is sent until the user clicks the explicit confirm button.
    function ask(message, label, action, successText) {
      confirmBar.hidden = false;
      const ok = el('button', 'btn primary', label);
      const cancel = el('button', 'btn', 'Cancel');
      ok.type = cancel.type = 'button';
      confirmBar.replaceChildren(el('span', 'confirm-msg', message), ok, cancel);
      ok.focus();
      cancel.onclick = () => { confirmBar.hidden = true; confirmBar.replaceChildren(); };
      ok.onclick = async () => {
        confirmBar.hidden = true;
        confirmBar.replaceChildren();
        busy = true;
        for (const b of buttons) b.disabled = true;
        setStatus('Working…');
        const res = await action();
        busy = false;
        for (const b of buttons) b.disabled = false;
        sync();
        if (res.ok) setDraft(ticket.id, ''); // the text was sent, so it is no longer a draft, wherever the user is now
        if (!isCurrent()) return; // moved on meanwhile: the screen now belongs to another ticket
        if (!res.ok) return setStatus(res.error, 'bad');
        ta.value = '';
        sync();
        await reloadDetail();
        if (isCurrent()) setStatus(successText, 'ok');
      };
    }

    // Compact layout: note type and hint on one line, then the text box with its buttons beside it.
    const head = el('div', 'c-head');
    if (seg) head.append(seg);
    head.append(hint);
    const main = el('div', 'c-main');
    main.append(ta, row);
    box.append(head, main, confirmBar, status);
  }

  // Re-read the ticket after a change, so what is shown is what ServiceNow now holds.
  async function reloadDetail() {
    const want = selected.id;
    const res = await send({ type: 'detail', kind: selected.kind, sysId: selected.sysId });
    if (!selected || selected.id !== want) return;
    if (!res.ok) return setStatus(res.error, 'bad');
    detail = res.data;
    const ta = composerEl.querySelector('textarea');
    const draft = ta ? ta.value : '';
    const kind = (composerEl.querySelector('input[name="notetype"]:checked') || {}).value;
    render();
    const ta2 = composerEl.querySelector('textarea');
    if (ta2) ta2.value = draft;
    if (kind) {
      const r = composerEl.querySelector(`input[name="notetype"][value="${kind}"]`);
      if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); }
    }
  }

  return { open, reload: load, close, isOpen: () => !!selected };
}
