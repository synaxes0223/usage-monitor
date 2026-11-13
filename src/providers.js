'use strict';
// Usage fetchers. Every fetcher resolves to:
//   { session: {pct, resetsAt} | null, week: {pct, resetsAt} | null, plan: string | null }
// pct is 0-100, resetsAt is epoch milliseconds or null.
//
// Auth styles:
//   web   - the account signed in inside an isolated browser session (partition) owned by this app
//   file  - a credential file written by the provider's CLI (Claude Code / Codex); read-only, never modified
//   token - Claude only: a pasted long-lived token from `claude setup-token`

const { BrowserWindow, session, net, safeStorage } = require('electron');
const fs = require('fs');

const LOGIN_URL = {
  claude: 'https://claude.ai/login',
  chatgpt: 'https://chatgpt.com/auth/login',
};

function partitionOf(acc) {
  return `persist:acct-${acc.id}`;
}

// Navigate a hidden window to a JSON endpoint and read the body. Going through a real
// navigation (instead of a bare HTTP client) carries the account's cookies and lets any
// bot-check interstitial resolve itself before the JSON arrives.
function navJson(win, url, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const wc = win.webContents;
    let status = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      wc.off('did-navigate', onNav);
      wc.off('did-finish-load', onLoad);
      wc.off('did-fail-load', onFail);
      fn(value);
    };
    const onNav = (_e, _url, code) => { status = code; };
    const onLoad = async () => {
      try {
        const text = await wc.executeJavaScript('document.body ? document.body.innerText : ""');
        finish(resolve, { status, json: JSON.parse(text) });
      } catch {
        // Not JSON (interstitial or login page). Keep waiting until the timeout.
      }
    };
    const onFail = (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) finish(reject, new Error(`Network error: ${desc}`));
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`No data returned (HTTP ${status || '?'}) - sign in again?`)),
      timeoutMs
    );
    wc.on('did-navigate', onNav);
    wc.on('did-finish-load', onLoad);
    wc.on('did-fail-load', onFail);
    wc.loadURL(url).catch(() => {});
  });
}

async function withHiddenWindow(acc, fn) {
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: { partition: partitionOf(acc), backgroundThrottling: false },
  });
  try {
    return await fn(win);
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function readJsonFile(file) {
  if (!file) throw new Error('No credential file configured');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error('Credential file not found');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Credential file is not valid JSON');
  }
}

// ---------- Claude ----------

function parseClaude(j, plan) {
  const one = (key) => {
    const w = j && j[key];
    if (!w || w.utilization == null) return null;
    return {
      pct: Number(w.utilization) || 0,
      resetsAt: w.resets_at ? Date.parse(w.resets_at) : null,
    };
  };
  return { session: one('five_hour'), week: one('seven_day'), plan: plan || null };
}

async function claudeWeb(acc) {
  return withHiddenWindow(acc, async (win) => {
    const orgs = await navJson(win, 'https://claude.ai/api/organizations');
    if (!Array.isArray(orgs.json) || orgs.json.length === 0) throw new Error('Not signed in');

    const ses = session.fromPartition(partitionOf(acc));
    const cookies = await ses.cookies.get({ url: 'https://claude.ai', name: 'lastActiveOrg' });
    const preferred = cookies[0] && cookies[0].value;
    const org =
      orgs.json.find((o) => o.uuid === preferred) ||
      orgs.json.find((o) => Array.isArray(o.capabilities) && o.capabilities.includes('chat')) ||
      orgs.json[0];

    const usage = await navJson(win, `https://claude.ai/api/organizations/${org.uuid}/usage`);
    if (usage.status >= 400) throw new Error(`Usage request failed (HTTP ${usage.status})`);
    return parseClaude(usage.json, null);
  });
}

async function claudeFile(acc) {
  const oauth = readJsonFile(acc.path).claudeAiOauth;
  if (!oauth || !oauth.accessToken) throw new Error('No Claude login in credential file');
  if (oauth.expiresAt && oauth.expiresAt < Date.now()) {
    // Refreshing here would rotate the token out from under Claude Code, so leave that to the CLI.
    throw new Error('Token expired - open Claude Code on this profile to renew it');
  }
  const res = await claudeUsageRequest(oauth.accessToken);
  if (res.status === 401) throw new Error('Token rejected - open Claude Code on this profile to renew it');
  if (res.status === 429) throw new Error('Rate limited by provider - will retry');
  if (!res.ok) throw new Error(`Usage request failed (HTTP ${res.status})`);
  return parseClaude(await res.json(), oauth.subscriptionType);
}

function claudeUsageRequest(token) {
  return net.fetch('https://api.anthropic.com/api/oauth/usage', {
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      Accept: 'application/json',
    },
  });
}

// Long-lived token from `claude setup-token` (valid about a year), stored encrypted by the OS.
// Such tokens may lack permission for the usage endpoint. In that case fall back to a
// one-token message request and read the limit headers on its response. That probe spends a
// sliver of usage and can start a session window, so it runs at most every PROBE_MIN_MS.
const PROBE_MIN_MS = 5 * 60 * 1000;
const probeOnly = new Set();
const probeCache = new Map(); // id -> { at, data }

async function claudeToken(acc) {
  if (!acc.tokenEnc) throw new Error('No token stored');
  let token;
  try {
    token = safeStorage.decryptString(Buffer.from(acc.tokenEnc, 'base64'));
  } catch {
    throw new Error('Stored token cannot be decrypted - remove and add the account again');
  }

  if (!probeOnly.has(acc.id)) {
    const res = await claudeUsageRequest(token);
    if (res.ok) return parseClaude(await res.json(), null);
    if (res.status === 401) throw new Error('Token rejected - create a new one with: claude setup-token');
    if (res.status === 429) throw new Error('Rate limited by provider - will retry');
    if (res.status !== 403) throw new Error(`Usage request failed (HTTP ${res.status})`);
    probeOnly.add(acc.id);
  }

  const cached = probeCache.get(acc.id);
  if (cached && Date.now() - cached.at < PROBE_MIN_MS) return cached.data;

  const res = await net.fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'oauth-2025-04-20',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-5-5',
      max_tokens: 1,
      system: "You are Claude Code, Anthropic's official CLI for Claude.",
      messages: [{ role: 'user', content: '.' }],
    }),
  });
  if (res.status === 401) throw new Error('Token rejected - create a new one with: claude setup-token');
  const header = (name) => res.headers.get(`anthropic-ratelimit-unified-${name}`);
  const one = (prefix) => {
    const used = header(`${prefix}-utilization`);
    if (used == null) return null;
    const value = Number(used) || 0;
    const reset = header(`${prefix}-reset`);
    return { pct: value <= 1 ? value * 100 : value, resetsAt: reset ? Number(reset) * 1000 : null };
  };
  const data = { session: one('5h'), week: one('7d'), plan: null };
  if (!data.session && !data.week) throw new Error(`Token cannot read usage (HTTP ${res.status})`);
  probeCache.set(acc.id, { at: Date.now(), data });
  return data;
}

// ---------- ChatGPT (limits shared by ChatGPT plan / Codex) ----------

function parseChatgpt(j, plan) {
  const rl = (j && j.rate_limit) || {};
  const windows = [rl.primary_window, rl.secondary_window].filter(Boolean).map((w) => ({
    seconds: Number(w.limit_window_seconds) || 0,
    pct: Number(w.used_percent) || 0,
    resetsAt: w.reset_at
      ? Number(w.reset_at) * 1000
      : w.reset_after_seconds != null
        ? Date.now() + Number(w.reset_after_seconds) * 1000
        : null,
  }));
  const strip = (w) => (w ? { pct: w.pct, resetsAt: w.resetsAt } : null);
  const DAY = 86400;
  let sessionWin = windows.find((w) => w.seconds > 0 && w.seconds <= DAY);
  let weekWin = windows.find((w) => w.seconds > DAY);
  // Window length missing: fall back to primary = session, secondary = week.
  if (!sessionWin && !weekWin && windows.length) [sessionWin, weekWin] = windows;
  return { session: strip(sessionWin), week: strip(weekWin), plan: plan || (j && j.plan_type) || null };
}

async function chatgptUsage(fetcher, accessToken, accountId) {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  if (accountId) headers['chatgpt-account-id'] = accountId;
  const res = await fetcher('https://chatgpt.com/backend-api/wham/usage', { headers });
  if (res.status === 401 || res.status === 403) throw new Error('Login rejected - sign in again');
  if (res.status === 429) throw new Error('Rate limited by provider - will retry');
  if (!res.ok) throw new Error(`Usage request failed (HTTP ${res.status})`);
  return res.json();
}

async function chatgptWeb(acc) {
  const auth = await withHiddenWindow(acc, (win) => navJson(win, 'https://chatgpt.com/api/auth/session'));
  const token = auth.json && auth.json.accessToken;
  if (!token) throw new Error('Not signed in');
  const account = auth.json.account || {};
  const ses = session.fromPartition(partitionOf(acc));
  const usage = await chatgptUsage((url, init) => ses.fetch(url, init), token, account.id);
  return parseChatgpt(usage, account.planType);
}

async function chatgptFile(acc) {
  const tokens = readJsonFile(acc.path).tokens;
  if (!tokens || !tokens.access_token) {
    throw new Error('No ChatGPT login in file (Codex is in API-key mode)');
  }
  const usage = await chatgptUsage((url, init) => net.fetch(url, init), tokens.access_token, tokens.account_id);
  return parseChatgpt(usage, null);
}

const FETCHERS = {
  'claude:web': claudeWeb,
  'claude:file': claudeFile,
  'claude:token': claudeToken,
  'chatgpt:web': chatgptWeb,
  'chatgpt:file': chatgptFile,
};

function fetchUsage(acc) {
  const fn = FETCHERS[`${acc.provider}:${acc.auth}`];
  if (!fn) return Promise.reject(new Error('Unsupported account type'));
  return fn(acc);
}

module.exports = { fetchUsage, partitionOf, LOGIN_URL };
