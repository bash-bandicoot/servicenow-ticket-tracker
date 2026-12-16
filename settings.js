import { getSettings } from './snow.js';

const PLACEHOLDER_URL = 'https://yourcompany.service-now.com';
const DEFAULT_INTERVAL_MIN = 5;

// Builds an element from an attribute map. `true` sets a bare attribute and `false` leaves it out.
function make(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value !== false) node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children);
  return node;
}

function field(className, label, control, hint) {
  const wrapper = make('label', { class: className }, make('span', { class: 'field-label' }, label), control);
  if (hint) wrapper.append(make('span', { class: 'hint' }, hint));
  return wrapper;
}

// Returns the origin to use, or the reason the text cannot be used.
function parseInstance(text) {
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return { error: 'Enter a full address such as ' + PLACEHOLDER_URL };
  }
  if (url.protocol !== 'https:') return { error: 'The ServiceNow URL must start with https://' };
  return { origin: url.origin }; // the API lives at the site root, so any pasted path is dropped
}

export async function mountSettingsForm(form, onSaved) {
  const inputs = {
    instance: make('input', { name: 'instance', type: 'url', required: true, spellcheck: 'false', placeholder: PLACEHOLDER_URL }),
    intervalMin: make('input', { name: 'intervalMin', type: 'number', min: 1, max: 120 }),
    notify: make('input', { name: 'notify', type: 'checkbox' }),
  };
  const outcome = make('span', { class: 'status', role: 'status' });

  form.replaceChildren(
    field('field', 'ServiceNow URL', inputs.instance,
      "The address you open ServiceNow at. Uses your browser's sign-in; no password or token is stored."),
    field('field field-narrow', 'Check every', make('span', { class: 'suffix-input' }, inputs.intervalMin, make('span', {}, 'min'))),
    make('label', { class: 'check' }, inputs.notify,
      make('span', {}, 'Desktop notifications for newly assigned tickets, approvals, and your tickets being resolved or closed')),
    make('div', { class: 'form-actions' }, make('button', { class: 'primary', type: 'submit' }, 'Test & save'), outcome),
  );

  const report = (text, ok) => {
    outcome.textContent = text;
    outcome.className = ok ? 'status ok' : 'status bad';
  };

  const saved = await getSettings();
  inputs.instance.value = saved.instance;
  inputs.intervalMin.value = String(saved.intervalMin);
  inputs.notify.checked = saved.notify;

  form.onsubmit = async event => {
    event.preventDefault();
    const parsed = parseInstance(inputs.instance.value);
    if (parsed.error) return report(parsed.error, false);

    const every = Math.max(1, parseInt(inputs.intervalMin.value, 10) || DEFAULT_INTERVAL_MIN);
    const settings = { instance: parsed.origin, intervalMin: every, notify: inputs.notify.checked };

    // Ask for the host first, with nothing awaited before it: Firefox only allows permissions.request()
    // while the click that triggered it is still being handled. A host that is already granted resolves
    // true at once, without a prompt.
    const granted = await chrome.permissions.request({ origins: [parsed.origin + '/*'] });
    if (!granted) return report('Permission for that ServiceNow host was denied.', false);

    report('Checking session…', true);
    const check = await chrome.runtime.sendMessage({ type: 'check', settings });
    if (!check || !check.ok) return report((check && check.error) || 'No response from the extension worker.', false);

    await chrome.storage.local.set({ ...settings, data: null });
    await chrome.runtime.sendMessage({ type: 'poll' });
    await chrome.runtime.sendMessage({ type: 'reschedule' });
    report('Saved', true);
    if (onSaved) onSaved(settings);
  };
}
