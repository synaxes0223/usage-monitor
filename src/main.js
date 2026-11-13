'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, dialog, screen, session, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { fetchUsage, partitionOf, LOGIN_URL } = require('./providers');

const WIDTH = 340;
const TAB = { width: 30, height: 64 };
const TOP_LEVEL = 'screen-saver'; // stays above the taskbar and ordinary always-on-top windows
let lastHeight = 120;
const PROVIDERS = ['claude', 'chatgpt'];
const AUTHS = ['web', 'file', 'token'];
// A usage increase only counts as activity when the previous sample is this fresh;
// otherwise the first poll after a long pause would look like "active right now".
const MAX_SAMPLE_GAP_MS = 15 * 60 * 1000;

let win = null;
let tray = null;
let cfg = null;
let cfgPath = null;
let pollTimer = null;
let quitting = false;
const live = {}; // id -> { data, error, updatedAt, loading }
const inflight = new Set();

// Present as a plain Chrome browser so provider sign-in pages behave normally.
app.userAgentFallback = app.userAgentFallback
  .replace(new RegExp(` ${app.getName()}/\\S+`, 'i'), '')
  .replace(/ Electron\/\S+/i, '');

// ---------- config ----------

function defaults() {
  return {
    accounts: [],
    settings: { pollSeconds: 60, activeMinutes: 5, alwaysOnTop: true, compact: true },
    activity: {}, // id -> { session, week, sampleAt, lastIncreaseAt }
    pos: null,
  };
}

function loadCfg() {
  cfgPath = path.join(app.getPath('userData'), 'config.json');
  const d = defaults();
  if (!fs.existsSync(cfgPath)) {
    cfg = d;
    detectLocalProfiles();
    saveCfg();
    return;
  }
  try {
    const j = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^﻿/, ''));
    cfg = { ...d, ...j, settings: { ...d.settings, ...(j.settings || {}) } };
  } catch {
    // Keep the unreadable file for inspection instead of silently discarding accounts.
    try { fs.renameSync(cfgPath, `${cfgPath}.broken-${Date.now()}`); } catch {}
    cfg = d;
  }
}

function saveCfg() {
  try {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  } catch (err) {
    console.error('Could not save config:', err.message);
  }
}

function newId() {
  return crypto.randomUUID().slice(0, 8);
}

// First run only: pick up CLI logins already on this machine so the widget is not empty.
function detectLocalProfiles() {
  const home = os.homedir();
  const seen = new Set();
  const addClaude = (dir, label) => {
    const file = path.join(dir, '.credentials.json');
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    try {
      if (!JSON.parse(fs.readFileSync(file, 'utf8')).claudeAiOauth.accessToken) return;
    } catch {
      return;
    }
    cfg.accounts.push({ id: newId(), provider: 'claude', auth: 'file', name: `Claude (${label})`, path: file });
  };
  if (process.env.CLAUDE_CONFIG_DIR) {
    addClaude(process.env.CLAUDE_CONFIG_DIR, path.basename(process.env.CLAUDE_CONFIG_DIR));
  }
  try {
    for (const entry of fs.readdirSync(path.join(home, 'claude'), { withFileTypes: true })) {
      if (entry.isDirectory()) addClaude(path.join(home, 'claude', entry.name), entry.name);
    }
  } catch {}
  addClaude(path.join(home, '.claude'), 'default');

  const codex = path.join(home, '.codex', 'auth.json');
  try {
    const tokens = JSON.parse(fs.readFileSync(codex, 'utf8')).tokens;
    if (tokens && tokens.access_token) {
      cfg.accounts.push({ id: newId(), provider: 'chatgpt', auth: 'file', name: 'ChatGPT (Codex)', path: codex });
    }
  } catch {}
}

// ---------- polling ----------

function recordActivity(id, data) {
  const a = cfg.activity[id] || (cfg.activity[id] = {});
  const now = Date.now();
  const s = data.session ? data.session.pct : null;
  const w = data.week ? data.week.pct : null;
  const fresh = a.sampleAt && now - a.sampleAt <= MAX_SAMPLE_GAP_MS;
  const rose = (prev, cur) => prev != null && cur != null && cur > prev;
  if (fresh && (rose(a.session, s) || rose(a.week, w))) a.lastIncreaseAt = now;
  a.session = s;
  a.week = w;
  a.sampleAt = now;
}

async function pollAccount(acc) {
  if (inflight.has(acc.id)) return;
  inflight.add(acc.id);
  const entry = live[acc.id] || (live[acc.id] = {});
  entry.loading = true;
  pushState();
  try {
    const data = await fetchUsage(acc);
    entry.data = data;
    entry.error = null;
    entry.updatedAt = Date.now();
    recordActivity(acc.id, data);
  } catch (err) {
    entry.error = err.message || String(err);
  } finally {
    entry.loading = false;
    inflight.delete(acc.id);
    pushState();
  }
}

async function pollAll() {
  await Promise.allSettled(cfg.accounts.map(pollAccount));
  saveCfg();
}

function schedulePoll() {
  clearTimeout(pollTimer);
  const seconds = Math.max(30, Number(cfg.settings.pollSeconds) || 60);
  pollTimer = setTimeout(async () => {
    await pollAll();
    schedulePoll();
  }, seconds * 1000);
}

function snapshot() {
  return {
    collapsed: !!cfg.collapsed,
    dockSide: cfg.dockSide || 'right',
    settings: { ...cfg.settings, openAtLogin: app.getLoginItemSettings(loginItemOptions()).openAtLogin },
    accounts: cfg.accounts.map((acc) => {
      const entry = live[acc.id] || {};
      const activity = cfg.activity[acc.id] || {};
      const { tokenEnc, ...visible } = acc; // the stored token never leaves the main process
      return {
        ...visible,
        data: entry.data || null,
        error: entry.error || null,
        updatedAt: entry.updatedAt || null,
        loading: !!entry.loading,
        lastActiveAt: activity.lastIncreaseAt || null,
      };
    }),
  };
}

function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
}

// ---------- windows ----------

function loginItemOptions() {
  // Unpackaged (npm start) runs need the app folder passed to electron.exe.
  return app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] };
}

function initialPosition() {
  const p = cfg.pos;
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
    const area = screen.getDisplayNearestPoint(p).workArea;
    const visible =
      p.x >= area.x - WIDTH + 60 && p.x <= area.x + area.width - 60 &&
      p.y >= area.y && p.y <= area.y + area.height - 40;
    if (visible) return p;
  }
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - WIDTH - 16, y: area.y + 16 };
}

function createWidget() {
  const pos = initialPosition();
  win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: cfg.width || WIDTH,
    height: 120,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: !!cfg.settings.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (cfg.settings.alwaysOnTop) win.setAlwaysOnTop(true, TOP_LEVEL);
  if (cfg.collapsed) placeTab();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('moved', () => {
    if (cfg.collapsed) return;
    const [x, y] = win.getPosition();
    cfg.pos = { x, y };
    saveCfg();
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      collapse();
    }
  });
}

// Hiding never removes the widget from the screen: it shrinks to a small arrow tab on the
// nearest side edge, and clicking the tab brings the widget back where it was.
function placeTab() {
  const p = cfg.pos || initialPosition();
  const area = screen.getDisplayNearestPoint(p).workArea;
  const x = cfg.dockSide === 'left' ? area.x : area.x + area.width - TAB.width;
  const y = Math.max(area.y, Math.min(p.y, area.y + area.height - TAB.height));
  win.setBounds({ x, y, width: TAB.width, height: TAB.height });
  // Windows may enforce a larger minimum size than requested; keep the tab flush with the edge.
  const actual = win.getBounds();
  if (cfg.dockSide !== 'left' && actual.x + actual.width !== area.x + area.width) {
    win.setPosition(area.x + area.width - actual.width, y);
  }
}

function collapse() {
  if (!win || cfg.collapsed) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  cfg.pos = { x: b.x, y: b.y };
  cfg.dockSide = b.x + b.width / 2 < area.x + area.width / 2 ? 'left' : 'right';
  cfg.collapsed = true;
  placeTab();
  saveCfg();
  pushState();
}

function expand() {
  if (!win) return;
  if (cfg.collapsed) {
    cfg.collapsed = false;
    const p = initialPosition();
    win.setBounds({ x: p.x, y: p.y, width: cfg.width || WIDTH, height: lastHeight });
    saveCfg();
    pushState();
  }
  win.show();
}

function toggleWidget() {
  if (cfg.collapsed) expand();
  else collapse();
}

function trayImage() {
  const n = 32;
  const buf = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - 15.5, y - 15.5);
      if ((d > 9 && d < 14.5) || d < 4.5) {
        const i = (y * n + x) * 4;
        buf[i] = 0x57; // B
        buf[i + 1] = 0x77; // G
        buf[i + 2] = 0xd9; // R
        buf[i + 3] = 0xff;
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: n, height: n });
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('AI Usage Monitor');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Expand / collapse widget', click: toggleWidget },
      { label: 'Refresh now', click: () => pollAll() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ])
  );
  tray.on('click', toggleWidget);
}

function openLogin(acc) {
  const loginWin = new BrowserWindow({
    width: 520,
    height: 780,
    title: `Sign in - ${acc.name}`,
    autoHideMenuBar: true,
    webPreferences: { partition: partitionOf(acc) },
  });
  loginWin.loadURL(LOGIN_URL[acc.provider]);
  loginWin.on('closed', () => {
    if (cfg.accounts.some((a) => a.id === acc.id)) pollAccount(acc).then(saveCfg);
  });
}

// ---------- IPC ----------

function findAccount(id) {
  return cfg.accounts.find((a) => a.id === id);
}

function registerIpc() {
  ipcMain.handle('state:get', () => snapshot());
  ipcMain.on('refresh', () => pollAll());

  ipcMain.handle('account:add', (_e, input) => {
    const provider = PROVIDERS.includes(input && input.provider) ? input.provider : null;
    const auth = AUTHS.includes(input && input.auth) ? input.auth : null;
    if (!provider || !auth) return { error: 'Invalid account type' };
    const filePath = auth === 'file' ? String(input.path || '').trim() : undefined;
    if (auth === 'file' && !filePath) return { error: 'Choose a credential file' };
    const fallback = provider === 'claude' ? 'Claude' : 'ChatGPT';
    const acc = {
      id: newId(),
      provider,
      auth,
      name: String(input.name || '').trim().slice(0, 40) || fallback,
    };
    if (filePath) acc.path = filePath;
    if (auth === 'token') {
      const token = String(input.token || '').trim();
      if (provider !== 'claude') return { error: 'Token sign-in is only available for Claude' };
      if (!token) return { error: 'Paste the token from: claude setup-token' };
      if (!safeStorage.isEncryptionAvailable()) return { error: 'Secure storage is unavailable on this system' };
      acc.tokenEnc = safeStorage.encryptString(token).toString('base64');
    }
    cfg.accounts.push(acc);
    saveCfg();
    pushState();
    if (auth === 'web') openLogin(acc);
    else pollAccount(acc).then(saveCfg);
    return { ok: true };
  });

  ipcMain.handle('account:remove', async (_e, id) => {
    const acc = findAccount(id);
    if (!acc) return;
    cfg.accounts = cfg.accounts.filter((a) => a.id !== id);
    delete cfg.activity[id];
    delete live[id];
    saveCfg();
    pushState();
    // Drop the sign-in cookies this app stored for the account. Credential files are never touched.
    if (acc.auth === 'web') {
      try { await session.fromPartition(partitionOf(acc)).clearStorageData(); } catch {}
    }
  });

  ipcMain.handle('account:rename', (_e, id, name) => {
    const acc = findAccount(id);
    const clean = String(name || '').trim().slice(0, 40);
    if (!acc || !clean) return;
    acc.name = clean;
    saveCfg();
    pushState();
  });

  ipcMain.on('account:login', (_e, id) => {
    const acc = findAccount(id);
    if (acc && acc.auth === 'web') openLogin(acc);
  });

  ipcMain.handle('file:pick', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose credential file',
      defaultPath: os.homedir(),
      properties: ['openFile', 'showHiddenFiles'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('settings:set', (_e, patch) => {
    const s = cfg.settings;
    if (patch.pollSeconds != null) s.pollSeconds = Math.min(3600, Math.max(30, Number(patch.pollSeconds) || 60));
    if (patch.activeMinutes != null) s.activeMinutes = Math.min(120, Math.max(1, Number(patch.activeMinutes) || 5));
    if (patch.alwaysOnTop != null) {
      s.alwaysOnTop = !!patch.alwaysOnTop;
      win.setAlwaysOnTop(s.alwaysOnTop, TOP_LEVEL);
    }
    if (patch.compact != null) s.compact = !!patch.compact;
    if (patch.openAtLogin != null) {
      app.setLoginItemSettings({ openAtLogin: !!patch.openAtLogin, ...loginItemOptions() });
    }
    saveCfg();
    schedulePoll();
    pushState();
  });

  ipcMain.on('window:resize', (_e, width, height) => {
    if (!win || win.isDestroyed() || cfg.collapsed) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const h = Math.max(30, Math.min(Math.round(Number(height) || 0), area.height - 24));
    const w = Math.max(200, Math.min(Math.round(Number(width) || WIDTH), 400));
    // When the width changes on the right half of the screen, keep the right edge in place.
    let x = b.x;
    if (w !== b.width && b.x + b.width / 2 > area.x + area.width / 2) x = b.x + b.width - w;
    lastHeight = h;
    win.setBounds({ x, y: b.y, width: w, height: h });
    if (w !== cfg.width || x !== b.x) {
      cfg.width = w;
      cfg.pos = { x, y: b.y };
      saveCfg();
    }
  });

  ipcMain.handle('account:color', (_e, id, color) => {
    const acc = findAccount(id);
    if (!acc) return;
    if (/^#[0-9a-f]{6}$/i.test(String(color))) acc.color = color;
    else delete acc.color;
    saveCfg();
    pushState();
  });

  ipcMain.on('window:collapse', collapse);
  ipcMain.on('window:expand', expand);
  ipcMain.on('app:quit', () => app.quit());
}

// ---------- lifecycle ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', expand);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {}); // lives in the tray

  app.whenReady().then(() => {
    loadCfg();
    // Start with Windows by default; the settings toggle can turn it off afterwards.
    if (!cfg.autostartInitialized) {
      app.setLoginItemSettings({ openAtLogin: true, ...loginItemOptions() });
      cfg.autostartInitialized = true;
      saveCfg();
    }
    registerIpc();
    createWidget();
    createTray();
    pollAll().then(schedulePoll);

    // Development aid: UM_SHOT=<file.png> saves a picture of the widget, then exits.
    if (process.env.UM_SHOT) {
      const wasCollapsed = !!cfg.collapsed;
      if (process.env.UM_SHOT_COLLAPSED) setTimeout(collapse, 3000);
      setTimeout(async () => {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(process.env.UM_SHOT, image.toPNG());
        console.log('bounds', JSON.stringify(win.getBounds()));
        console.log('state', JSON.stringify(snapshot().accounts.map((a) => ({ name: a.name, data: a.data, error: a.error }))));
        if (process.env.UM_SHOT_COLLAPSED && !wasCollapsed) expand(); // leave things as they were
        app.quit();
      }, Number(process.env.UM_SHOT_DELAY) || 9000);
    }
  });
}
