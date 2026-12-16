# Ticket Tracker for ServiceNow

Your ServiceNow work, one click away in the Chrome, Edge or Firefox toolbar. A badge and popup for the incidents,
requests, changes and approvals that are assigned to you or waiting on you, for any ServiceNow instance.

> Independent open-source project. Not affiliated with, endorsed by, or sponsored by ServiceNow, Inc.
> "ServiceNow" is a trademark of ServiceNow, Inc.

**Quick links:** [Install](#install) · [Update](#update) · [Troubleshooting](#troubleshooting) · [Privacy](#permissions-and-privacy) · [Status](#status)

## Contents

- [What it is](#what-it-is)
- [Tabs](#tabs): what each tab shows, type filters, ordering, limits
- [Ticket detail and actions](#ticket-detail-and-actions): read history, comment, assign, approve
- [Install](#install)
  - [1. Get the files](#1-get-the-files): `git clone` or ZIP download
  - [2a. Chrome or Edge: load the folder](#2a-chrome-or-edge-load-the-folder): Load unpacked
  - [2b. Firefox: load the folder](#2b-firefox-load-the-folder): Load Temporary Add-on
  - [2c. Firefox: after a restart](#2c-firefox-after-a-restart): load it again by hand
  - [3. First run](#3-first-run): enter your ServiceNow URL
  - [Update](#update) · [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Permissions and privacy](#permissions-and-privacy)
- [Status](#status): what is verified and what is not
- [How it works](#how-it-works)
- [Development](#development)
- [Contributing](#contributing) · [License](#license)

## What it is

A browser extension (Manifest V3) for Chrome, Edge and Firefox that keeps your ServiceNow work one click from the
toolbar. The badge counts
incidents (INC), requests (RITM), change requests (CHG), catalog tasks (SCTASK), change tasks (CTASK) and
problems (PRB) assigned to you, plus approvals waiting on you. It follows the light or dark setting of your system,
or the sun/moon button.

It uses the ServiceNow session you already have in the browser. You do not create a token, and no password is
entered or stored.

<p align="center">
  <img src="docs/assets/screenshots/popup-assigned-light.png" width="48%" alt="Assigned to me tab, light theme, with SLA tags and last-comment preview">
  <img src="docs/assets/screenshots/popup-assigned-dark.png" width="48%" alt="Assigned to me tab, dark theme">
</p>
<p align="center">
  <img src="docs/assets/screenshots/popup-queue-everyone-light.png" width="48%" alt="Group queue tab with the Everyone scope, showing each ticket's owner and the type filter bar">
  <img src="docs/assets/screenshots/popup-detail-dark.png" width="48%" alt="Ticket detail inside the popup, dark theme: fields, description, activity and comment box">
</p>

Screenshots use made-up tickets. The sample names are Looney Tunes characters, trademarks of their owner, used here only as a joke.

## Tabs

| Tab | ServiceNow query (Table API) |
|---|---|
| Assigned to me | Active `incident`, `sc_req_item`, `change_request`, `sc_task`, `change_task`, `problem` with `assigned_to` = you |
| Group queue | Open tickets of the same tables in a group you belong to (`sys_user_grmember`), so it follows any user's teams. A switch at the right of the filter bar chooses **Unassigned** (nobody owns it yet, the default and the tab's badge count) or **Everyone** (also what your teammates already own, with each owner's name) |
| Raised by me | Active incidents, requests, changes and problems where you are caller / requested for / requested by, or `opened_by` |
| Needs reply | Tickets you raised whose state or hold reason says they are waiting on you: Awaiting Caller, Awaiting User Info, Pending Customer, a plain Pending. Awaiting a vendor, a change or an approval does not count |
| Approvals | `sysapproval_approver` rows in state `requested` for you |

**Type filters:** a chip bar under the tabs (All, INC, RITM, CHG, SCTASK, CTASK, PRB) shows how many of each type
the current tab holds, dims types with none, and filters the list when you click one (click again for All). The
choice is remembered per tab. Approvals are filtered by the record they ask about.

**Order:** most urgent first: SLA breached, SLA at risk (75% or more of the time used), then ServiceNow priority,
then most recently updated. Approvals are listed longest-waiting first. The badge turns red when any assigned
ticket has breached its SLA.

**How many tickets are read:** each list is read in pages of 100, up to 500 per type and tab. If a list reaches
that limit the footer says so; use *More on ServiceNow* for the rest. Only **open** tickets are included. Resolved,
closed and cancelled ones are left out: incidents, requests and catalog tasks are filtered by state code on the
server (an incident stays `active` while Resolved, so `active=true` alone is not enough), and any ticket whose state
reads Resolved, Closed or Cancelled is dropped as a safety net. The state codes are ServiceNow's defaults; see
[Status](#status) if your instance customises them.

## Ticket detail and actions

Click a ticket (anywhere on its row) and the popup switches to that ticket's detail view, at the same size, with a
**Back** arrow in the top-left (or Esc) that returns to the list. Ctrl/Cmd-click opens the record in ServiceNow
instead. Each row also shows the newest comment or work note as a one-line preview.

The detail view shows the key fields and description on the left and the comment / work-note history on the right,
with a compact box below that lets you:

| Action | What it does |
|---|---|
| **Post a comment** | Adds a customer-visible comment (the requester sees it) |
| **Add a work note** | Adds an internal note |
| **Assign to me** | Sets *Assigned to* to you (shown only when unassigned); **Take over** if someone else owns it; hidden when it is already yours |
| **Approve / Reject** | Records your decision on an approval; rejecting needs a reason |

Every change asks for a confirm click first, then re-reads the ticket from ServiceNow so the view shows what was
actually saved. Changes use your own ServiceNow permissions, are recorded under your name, and cannot be undone
from the extension. The popup closes when you click outside it, so your half-typed text is kept as a
per-ticket draft and comes back when you reopen that ticket. Comment and work-note history needs read access to
`sys_journal_field`; if your account lacks it, the view says so and the list previews stay empty.

## Install

Built and used in Chrome on Linux. The same folder, with the same `manifest.json`, also loads in Firefox 140 or
newer (Firefox for Android has not been tried). Edge and other Chromium browsers that support Manifest V3 should
work like Chrome but have not been tried; see [Status](#status). The extension is not in any browser store, so you
load it from a folder. You need a ServiceNow account on your organisation's instance. If your browser is managed,
your administrator may block loading unpacked extensions.

| Browser | Steps |
|---|---|
| Chrome, Edge, other Chromium | [1](#1-get-the-files), then [2a](#2a-chrome-or-edge-load-the-folder), then [3](#3-first-run) |
| Firefox | [1](#1-get-the-files), then [2b](#2b-firefox-load-the-folder), then [3](#3-first-run); after each Firefox restart see [2c](#2c-firefox-after-a-restart) |

### 1. Get the files

Pick one.

**Option A: git clone (easiest to update later)**

```bash
git clone https://github.com/bash-bandicoot/servicenow-ticket-tracker.git
```

This creates a `servicenow-ticket-tracker` folder in the current directory. Put it somewhere permanent, for
example `~/tools` on macOS and Linux or `C:\Tools` on Windows.

**Option B: download a ZIP (no git needed)**

1. Open <https://github.com/bash-bandicoot/servicenow-ticket-tracker/archive/refs/heads/main.zip>
   (or open the repository, click **Code**, then **Download ZIP**).
2. Extract it to a permanent folder, for example `~/tools` or `C:\Tools`. You get a folder named
   `servicenow-ticket-tracker-main`.

The browser reads the extension from this folder every time it starts, so do not move, rename or delete it
afterwards.

### 2a. Chrome or Edge: load the folder

1. Open a new tab and go to `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode** (switch at the top right).
3. Click **Load unpacked**.
4. Select the folder that **directly contains `manifest.json`** (`servicenow-ticket-tracker` or
   `servicenow-ticket-tracker-main`), not its parent, and click **Select** / **Open**.
5. "Ticket Tracker for ServiceNow" appears in the list with no errors, and its settings page opens. Click the
   puzzle-piece icon in the toolbar and **pin** the extension.

### 2b. Firefox: load the folder

There is nothing to build or install first.

1. In Firefox, open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select the `manifest.json` file inside the folder from step 1
   (`servicenow-ticket-tracker` or `servicenow-ticket-tracker-main`). Keep the folder under your home folder:
   Firefox installed as a snap cannot read other places such as `/tmp`.
3. "Ticket Tracker for ServiceNow" appears under **Temporary Extensions** and its settings page opens. Click the
   puzzle-piece (Extensions) icon in the toolbar, open the gear next to the extension and choose
   **Pin to Toolbar**.

**A temporary add-on is removed when Firefox quits.** Firefox forgets it at every restart: see 2c.

### 2c. Firefox: after a restart

Standard (release) Firefox only runs add-ons that Mozilla has signed, and signing means uploading the extension
to Mozilla, so this project is not signed. The folder you load in 2b is a temporary add-on: **Firefox removes it
every time it quits**, including after a Firefox update, and the badge goes with it.

To bring it back, load it again by hand. It takes about ten seconds:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select the same `manifest.json` as before.
3. The extension is back and starts checking again by itself. Your settings (URL, check interval, notifications)
   are kept, so there is nothing to set up again. Pin it again if its toolbar icon is missing.

Do not move, rename or delete the folder between restarts: Firefox reads the files from it again each time.

**To stop reloading by hand: Firefox ESR, Developer Edition, Nightly or an unbranded build.** Mozilla documents
that these can run unsigned add-ons, with no upload anywhere; this route has not been tried with this extension.
Set `xpinstall.signatures.required` to `false` in `about:config`, run `npm run package:firefox` (needs Node 20 or
newer; it writes a `.zip` into `dist/`), then in `about:addons` click the gear and choose
**Install Add-on From File...**.

### 3. First run

1. Open your ServiceNow instance in a tab and sign in. Keep that tab open.
2. In the extension's settings (it opens after install; later, click the icon and then the gear), enter the address
   you use to open ServiceNow, for example `https://yourcompany.service-now.com`. Only `https://` addresses are
   accepted, and anything after the host name is dropped.
3. Click **Test & save** and allow the permission prompt for that site.
4. The badge shows your assigned tickets plus approvals waiting on you.

If the badge shows `?`, sign in to ServiceNow again; the extension retries by itself when a ServiceNow tab finishes
loading, or click the refresh icon.

<p align="center">
  <img src="docs/assets/screenshots/popup-first-run-light.png" width="48%" alt="First-run settings screen asking for the ServiceNow URL">
</p>

### Update

- **git clone:** run `git pull` inside the folder.
- **ZIP:** download the new ZIP and extract it over the same folder path.

Then reload the extension:

- **Chrome or Edge:** open `chrome://extensions` and click the circular reload arrow on the extension's card.
- **Firefox:** open `about:debugging#/runtime/this-firefox` and click **Reload** on the extension's card.

### Uninstall

- **Chrome or Edge:** click **Remove** on the extension's card in `chrome://extensions`, then delete the folder.
- **Firefox:** click **Remove** on its card in `about:debugging`, or just restart Firefox. Then delete the folder.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Chrome: "Load unpacked" is missing or greyed out | Developer mode is off, or your browser policy disables it. Turn it on; if it is locked, the browser is managed and blocks side-loaded extensions. |
| Chrome: "Manifest file is missing or unreadable" | You selected the wrong folder. Select the one that contains `manifest.json`. |
| Chrome: extension disappeared after a restart | The folder was moved or deleted. Restore it and load it again. |
| Firefox: the extension is gone after a restart | A temporary add-on is removed when Firefox quits. Load it again as described in [2c](#2c-firefox-after-a-restart). |
| Badge shows `?` or "Not signed in" (for example after the laptop slept overnight) | Open your ServiceNow address, sign in, keep the tab open. The extension retries by itself when that tab finishes loading; or click refresh. The message ends with what was tried, such as `1 ServiceNow tab(s) open, 1 rejected`; include it when reporting a problem. |
| "Enter your ServiceNow URL in Settings" | No instance is saved yet. Open Settings (gear), enter the address and click **Test & save**. |
| Test & save says permission denied | Click **Test & save** again and choose Allow on the permission prompt. |
| Chrome shows a "Disable developer mode extensions" notice at startup | Expected for side-loaded extensions. Dismiss it. |
| A ticket you expect is missing, or a finished one is listed | Your instance may use custom state values. See [Status](#status). |

## Permissions and privacy

| Permission | Why |
|---|---|
| Access to your ServiceNow address only | Requested when you save the URL; used for the API requests below. The manifest declares `https://*/*` as an *optional* permission so any instance can be chosen, and the browser asks for the one host you enter. |
| `tabs`, `scripting` | Read the page's CSRF token (`g_ck`) from an open ServiceNow tab, and retry when a ServiceNow tab finishes loading while you are signed out |
| `storage` | Settings, the last result (so the popup opens instantly) and unsent drafts |
| `alarms` | Poll on your chosen interval |
| `notifications` | Optional desktop notifications for newly assigned tickets, approvals and your tickets being resolved |

The extension talks only to the ServiceNow address you enter. There is no analytics and no other server. Ticket
titles, numbers and the newest comment per ticket are cached in the browser's extension storage on your machine
until you remove the extension. Nothing is posted to ServiceNow until you click a confirm button.

## Status

Please read this before relying on the write actions.

| Area | State |
|---|---|
| Ticket lists, tabs, filters, sign-in recovery | Used on a real instance |
| Automated tests (`npm test`) | 28 tests. 14 run against a simulated server: token choice, stale and rejected tokens, parallel requests, write refusals, first-run setup, retry after sign-in. 7 check that the one `manifest.json` is valid for both browsers and that every file it names exists. 7 are regression tests: a token is never sent to another instance, a bad timestamp does not fail a poll, the Needs reply rule, and a write that finishes after you left the ticket |
| Firefox | Loaded as a temporary add-on in Firefox 158 on Linux and driven against a simulated ServiceNow server: first-run setup, polling, sign-in recovery with stale and rotated tokens, badge, notifications, popup and settings page. Not tried against a real instance, and the permission prompt for your ServiceNow host was not clicked through in that run |
| Chromium | Loaded in Chromium 156 on Linux with no manifest warnings or errors |
| Comment, work note, assign, approve, reject | Implemented with a confirm step. Covered only by simulated tests so far. Try them on a test ticket first |
| Comment history and previews | Need read access to `sys_journal_field`; not every account has it |
| Custom state values | Open-ticket filtering uses ServiceNow's default state codes (incident `6,7,8`, request item `3,4,9`, catalog task `3,4,7`). Instances that renumber states may list finished tickets or hide open ones. The codes are in `KINDS` in `snow.js` |
| Edge, Brave, other browsers | Not tried |

## How it works

```mermaid
flowchart LR
  A[Alarm every N min<br/>or popup opens] --> B[background.js poll]
  B --> C{CSRF token}
  C -->|each open ServiceNow tab,<br/>most recent first| D[read g_ck from the page]
  C -->|no tab, or all rejected| E[parse g_ck from nav_to.do]
  D --> F[Table API requests<br/>incident, RITM, change,<br/>task_sla, approvals, groups]
  E --> F
  F --> G[(chrome.storage.local)]
  G --> H[Toolbar badge + notifications]
  G --> I[popup.js renders tabs]
```

| File | Role |
|---|---|
| `snow.js` | Table API client: token search, queries, parsing, SLA, queue, previews, detail and change calls |
| `poll.js`, `background.js` | Scheduled polling, badge, notifications; the only place requests run |
| `popup.*`, `theme.js` | Popup UI and theme tokens (`popup.css`) |
| `list.js` | Tabs and ticket rows |
| `detail.js` | Ticket detail view: fields, history, comment, work note, assign, approve / reject |
| `settings.js`, `options.*` | Settings form shared by the popup and the options page |
| `manifest.json` | One manifest for every browser. It names the worker twice, as `service_worker` for Chrome and Edge and as `scripts` for Firefox (each ignores the other), and adds Firefox's add-on ID. The version lives only here |
| `test/` | Node tests with a simulated ServiceNow and a stubbed `chrome` API, plus the manifest checks |

ServiceNow rejects session-cookie API calls that lack the page's CSRF token. The extension therefore tries the
token of every open ServiceNow tab (most recently used first), keeps the first one the server accepts, and falls back
to reading it from the instance's own page. A tab left over from before your session expired still reports a token
the server rejects, which is why each candidate is checked rather than the first one trusted.

All ServiceNow requests run in the background (a service worker in Chrome, an event page in Firefox), never in a
popup page, so an expired session cannot trigger the browser's Basic-auth dialog.

## Development

There is no build step and no dependency; load the folder as described above. The tests and scripts need Node 20 or
newer:

```bash
npm test                  # unit tests, and checks that the manifest works for both browsers
npm run lint:firefox      # Mozilla's web-ext lint (reports 1 manifest warning, Firefox ignores service_worker, and 2 innerHTML notices)
npm run package:firefox   # writes dist/ticket_tracker_for_servicenow-<version>.zip
```

To release a new version, change `version` in `manifest.json` and in `package.json`; a test fails if they differ.

## Contributing

Issues and pull requests are welcome. Please do not paste real ticket data, host names or tokens into issues; the
text at the end of a "Not signed in" message is safe to share. Instances differ a lot, so a report that says which
tab, state values or access rules are involved is the most useful kind.

## License

[MIT](LICENSE). The popup's icons are from [Lucide](https://lucide.dev) (ISC license); see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
