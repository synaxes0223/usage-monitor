'use strict';
/* global api */

const $ = (id) => document.getElementById(id);
const PROVIDER_LABEL = { claude: 'Claude', chatgpt: 'ChatGPT' };

let state = { accounts: [], settings: {} };
let accountListSignature = '';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Small provider marks, drawn here so the app needs no image files. They are simplified
// look-alikes (Claude: orange starburst, ChatGPT: green six-lobe knot), not the official artwork.
const SVG_NS = 'http://www.w3.org/2000/svg';
function providerIcon(provider) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `picon ${provider}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', PROVIDER_LABEL[provider] || provider);
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = PROVIDER_LABEL[provider] || provider;
  svg.append(title);
  const add = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };
  if (provider === 'claude') {
    for (let i = 0; i < 12; i++) {
      const angle = (i * Math.PI) / 6 + 0.12;
      const outer = i % 2 ? 5.6 : 7;
      add('line', {
        x1: 8 + Math.cos(angle) * 1.6,
        y1: 8 + Math.sin(angle) * 1.6,
        x2: 8 + Math.cos(angle) * outer,
        y2: 8 + Math.sin(angle) * outer,
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
      });
    }
  } else {
    for (let i = 0; i < 6; i++) {
      add('rect', {
        x: 5.4, y: 1.2, width: 5.2, height: 8.2, rx: 2.6,
        fill: 'none',
        'stroke-width': 1.15,
        transform: `rotate(${i * 60} 8 8)`,
      });
    }
  }
  return svg;
}

function duration(ms) {
  const totalMinutes = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function resetText(resetsAt, withDay) {
  if (!resetsAt) return 'not started';
  const left = resetsAt - Date.now();
  if (left <= 0) return 'renewing now';
  if (!withDay) return `renews in ${duration(left)}`;
  const when = new Date(resetsAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return `renews ${when} (${duration(left)})`;
}

function level(pct) {
  if (pct >= 85) return 'bad';
  if (pct >= 60) return 'warn';
  return '';
}

function metric(label, win, withDay) {
  const box = el('div', 'metric');
  const top = el('div', 'metric-top');
  top.append(el('span', 'metric-label', label));
  if (!win) {
    top.append(el('span', 'metric-reset', 'no data'));
    box.append(top);
    return box;
  }
  const pct = Math.max(0, Math.min(100, win.pct));
  const lv = level(pct);
  top.append(el('span', 'metric-reset', resetText(win.resetsAt, withDay)));
  top.append(el('span', `metric-pct ${lv}`, `${Math.round(pct)}%`));
  const bar = el('progress', lv);
  bar.max = 100;
  bar.value = pct;
  box.append(top, bar);
  return box;
}

function isActive(acc) {
  const windowMs = (state.settings.activeMinutes || 5) * 60000;
  return !!acc.lastActiveAt && Date.now() - acc.lastActiveAt <= windowMs;
}

function statusTitle(acc) {
  return acc.lastActiveAt
    ? `Last usage seen ${duration(Date.now() - acc.lastActiveAt)} ago`
    : 'No usage seen since monitoring started';
}

// Account colour chosen in settings tints the whole card.
function tint(box, acc) {
  if (acc.color) {
    box.classList.add('tinted');
    box.style.setProperty('--acct', acc.color);
  }
}

function compactCell(letter, label, win, withDay) {
  const cell = el('span', 'cell');
  cell.append(el('span', 'cell-key', letter));
  if (!win) {
    cell.append(el('span', 'cell-time', '–'));
    cell.title = `${label}: no data`;
    return cell;
  }
  const pct = Math.max(0, Math.min(100, win.pct));
  const lv = level(pct);
  if (lv) cell.classList.add(lv);
  cell.style.setProperty('--p', `${pct}%`);
  cell.append(el('b', null, `${Math.round(pct)}%`));
  const left = win.resetsAt ? win.resetsAt - Date.now() : null;
  cell.append(el('span', 'cell-time', left == null ? '–' : left <= 0 ? 'now' : duration(left)));
  cell.title = `${label}: ${Math.round(pct)}% used, ${resetText(win.resetsAt, withDay)}`;
  return cell;
}

function compactCard(acc) {
  const box = el('div', `card compact ${acc.provider}`);
  tint(box, acc);
  const row = el('div', 'crow');
  const active = isActive(acc);
  const dot = el('span', `dot ${active ? 'active' : ''}`);
  dot.title = `${active ? 'Active' : 'Idle'}. ${statusTitle(acc)}`;
  const name = el('span', 'name', acc.name);
  name.title = [acc.name, PROVIDER_LABEL[acc.provider], acc.data && acc.data.plan].filter(Boolean).join(' · ');
  row.append(dot, providerIcon(acc.provider), name);
  if (acc.data) {
    row.append(
      compactCell('S', 'Session', acc.data.session, false),
      compactCell('W', 'Week', acc.data.week, true)
    );
  } else if (!acc.error) {
    row.append(el('span', 'cell-time', acc.loading ? 'Loading…' : 'Waiting'));
  }
  box.append(row);
  if (acc.error) {
    const note = el('div', 'note error');
    note.append(el('span', null, acc.error));
    if (acc.auth === 'web') {
      const btn = el('button', null, 'Sign in');
      btn.addEventListener('click', () => api.login(acc.id));
      note.append(btn);
    }
    box.append(note);
  }
  return box;
}

function card(acc) {
  if (state.settings.compact) return compactCard(acc);
  const box = el('div', `card ${acc.provider}`);
  tint(box, acc);
  const head = el('div', 'card-head');
  head.append(providerIcon(acc.provider), el('span', 'name', acc.name));
  const plan = [PROVIDER_LABEL[acc.provider], acc.data && acc.data.plan].filter(Boolean).join(' · ');
  head.append(el('span', 'plan', plan));
  const active = isActive(acc);
  const status = el('span', `status ${active ? 'active' : ''}`, active ? 'active' : 'idle');
  status.title = statusTitle(acc);
  head.append(status);
  box.append(head);

  if (acc.data) {
    box.append(metric('Session', acc.data.session, false), metric('Week', acc.data.week, true));
  }

  if (acc.error) {
    const note = el('div', 'note error');
    note.append(el('span', null, acc.error));
    if (acc.auth === 'web') {
      const btn = el('button', null, 'Sign in');
      btn.addEventListener('click', () => api.login(acc.id));
      note.append(btn);
    }
    box.append(note);
  } else if (!acc.data) {
    box.append(el('div', 'note', acc.loading ? 'Loading…' : 'Waiting for first reading'));
  }
  return box;
}

function renderCards() {
  const cards = $('cards');
  cards.replaceChildren();
  if (state.accounts.length === 0) {
    cards.append(el('div', 'empty', 'No accounts yet. Open settings (⚙) to add one.'));
  }
  for (const acc of state.accounts) cards.append(card(acc));

  const activeCount = state.accounts.filter(isActive).length;
  $('summary').textContent = state.accounts.length ? `${activeCount} of ${state.accounts.length} active` : '';
  $('btn-refresh').classList.toggle('spin', state.accounts.some((a) => a.loading));
}

function renderAccountList() {
  // Rebuild only when the account set changes, so typing in a name field is not interrupted.
  const signature = JSON.stringify(state.accounts.map((a) => [a.id, a.name, a.auth, a.color || '']));
  if (signature === accountListSignature) return;
  accountListSignature = signature;

  const list = $('account-list');
  list.replaceChildren();
  if (state.accounts.length === 0) list.append(el('p', 'hint', 'None yet.'));
  for (const acc of state.accounts) {
    const row = el('div', 'acct');
    const tag = providerIcon(acc.provider);
    const name = el('input');
    name.type = 'text';
    name.maxLength = 40;
    name.value = acc.name;
    name.title =
      acc.auth === 'file' ? acc.path : acc.auth === 'token' ? 'Long-lived token' : 'Signed in through browser window';
    name.addEventListener('change', () => api.renameAccount(acc.id, name.value));
    const color = el('input');
    color.type = 'color';
    color.title = 'Background colour for this account';
    color.value = acc.color || (acc.provider === 'claude' ? '#d97757' : '#19c39c');
    color.addEventListener('change', () => api.setAccountColor(acc.id, color.value));
    row.append(tag, name, color);
    if (acc.color) {
      const clear = el('button', 'icon', '×');
      clear.type = 'button';
      clear.title = 'Clear colour (back to neutral)';
      clear.addEventListener('click', () => api.setAccountColor(acc.id, null));
      row.append(clear);
    }
    if (acc.auth === 'web') {
      const login = el('button', null, 'Sign in');
      login.type = 'button';
      login.addEventListener('click', () => api.login(acc.id));
      row.append(login);
    }
    const remove = el('button', 'danger', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      if (remove.dataset.armed) return api.removeAccount(acc.id);
      remove.dataset.armed = '1';
      remove.textContent = 'Confirm?';
      setTimeout(() => {
        delete remove.dataset.armed;
        remove.textContent = 'Remove';
      }, 3000);
    });
    row.append(remove);
    list.append(row);
  }
}

function renderSettings() {
  const s = state.settings;
  const setSelect = (select, value) => {
    if (document.activeElement === select) return;
    const wanted = String(value);
    if (![...select.options].some((o) => o.value === wanted)) select.add(new Option(wanted, wanted));
    select.value = wanted;
  };
  setSelect($('set-poll'), s.pollSeconds);
  setSelect($('set-active'), s.activeMinutes);
  $('set-compact').checked = !!s.compact;
  $('set-top').checked = !!s.alwaysOnTop;
  $('set-login').checked = !!s.openAtLogin;
}

function renderCollapsed() {
  const tab = $('tab');
  const left = state.dockSide === 'left';
  tab.hidden = !state.collapsed;
  $('widget').hidden = !!state.collapsed;
  tab.textContent = left ? '›' : '‹';
  tab.classList.toggle('left', left);
  // Green arrow while any account is in use, so the tab still tells something at a glance.
  tab.classList.toggle('busy', state.accounts.some(isActive));
}

// Keep the window exactly as large as the widget. Compact mode is narrower, except while
// the settings panel is open, which needs the full width for its form.
function sendSize() {
  if (state.collapsed) return;
  const compact = !!state.settings.compact;
  $('widget').classList.toggle('compact', compact);
  const width = compact && $('settings').hidden ? 300 : 340;
  api.resize(width, Math.ceil($('widget').getBoundingClientRect().height));
}

function render() {
  renderCollapsed();
  renderCards();
  renderAccountList();
  renderSettings();
  sendSize();
}

function updateAddForm() {
  const provider = $('add-provider').value;
  // Long-lived tokens exist only for Claude.
  $('add-auth-token').disabled = provider !== 'claude';
  if (provider !== 'claude' && $('add-auth').value === 'token') $('add-auth').value = 'web';
  const auth = $('add-auth').value;
  const viaFile = auth === 'file';
  $('add-path-row').hidden = !viaFile;
  $('add-token-row').hidden = auth !== 'token';
  $('add-error').hidden = true;
  if (auth === 'token') {
    $('add-hint').textContent =
      'Run "claude setup-token" in a terminal signed in to this account, then paste the token. Stored encrypted on this PC.';
  } else if (!viaFile) {
    $('add-hint').textContent =
      'Opens a sign-in window kept separate for this account, so several accounts can stay signed in at once.';
  } else if (provider === 'claude') {
    $('add-hint').textContent = 'Claude Code login file: <config folder>\\.credentials.json. Read only.';
  } else {
    $('add-hint').textContent = 'Codex login file: %USERPROFILE%\\.codex\\auth.json. Read only.';
  }
}

// ---------- wiring ----------

$('btn-refresh').addEventListener('click', () => api.refresh());
$('btn-hide').addEventListener('click', () => api.collapse());
$('tab').addEventListener('click', () => api.expand());
$('btn-quit').addEventListener('click', () => api.quit());

function toggleSettings(show) {
  $('settings').hidden = !show;
  $('btn-settings').classList.toggle('on', show);
  sendSize();
}
$('btn-settings').addEventListener('click', () => toggleSettings($('settings').hidden));
$('btn-done').addEventListener('click', () => toggleSettings(false));

$('add-provider').addEventListener('change', updateAddForm);
$('add-auth').addEventListener('change', updateAddForm);
$('add-browse').addEventListener('click', async () => {
  const file = await api.pickFile();
  if (file) $('add-path').value = file;
});
$('add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const result = await api.addAccount({
    provider: $('add-provider').value,
    auth: $('add-auth').value,
    name: $('add-name').value,
    path: $('add-path').value,
    token: $('add-token').value,
  });
  if (result && result.error) {
    $('add-error').textContent = result.error;
    $('add-error').hidden = false;
    return;
  }
  $('add-name').value = '';
  $('add-path').value = '';
  $('add-token').value = '';
  $('add-error').hidden = true;
});

$('set-poll').addEventListener('change', (e) => api.setSettings({ pollSeconds: Number(e.target.value) }));
$('set-active').addEventListener('change', (e) => api.setSettings({ activeMinutes: Number(e.target.value) }));
$('set-top').addEventListener('change', (e) => api.setSettings({ alwaysOnTop: e.target.checked }));
$('set-login').addEventListener('change', (e) => api.setSettings({ openAtLogin: e.target.checked }));

$('set-compact').addEventListener('change', (e) => api.setSettings({ compact: e.target.checked }));

new ResizeObserver(sendSize).observe($('widget'));

api.onState((next) => {
  state = next;
  render();
});
api.getState().then((initial) => {
  state = initial;
  updateAddForm();
  render();
});

// Countdowns and the active/idle badge move with the clock, not only with new data.
setInterval(() => {
  renderCollapsed();
  renderCards();
}, 20000);
