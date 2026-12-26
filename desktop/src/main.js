const { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, nativeTheme, safeStorage, screen } = require('electron');
const { autoUpdater } = require('electron-updater');
const os = require('node:os');
const path = require('node:path');
const { createApi } = require('./api');
const { Controller } = require('./controller');
const { Forwarder } = require('./forwarder');
const { Laptop } = require('./laptop');
const { createMeter } = require('./meter');
const { Network } = require('./network');
const { describe } = require('./problem');
const { createStore } = require('./store');

const UPDATE_CHECK_EVERY = 2 * 60 * 60 * 1000;
const config = require('../app.config.json');
const apiUrl = ((!app.isPackaged && process.env.NODE_CONNECT_API_URL) || config.apiUrl).replace(/\/$/, '');
const icon = path.join(__dirname, '..', 'build', 'icon.png');

let window = null;
let tray = null;
let controller = null;
let quitting = false;
let update = '';
let meter = null;
let forwarder = null;
let network = null;

const vault = {
  lock: (text) => {
    if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(text).toString('base64');
    if (app.isPackaged) throw new Error('Windows could not protect the sign-in details.');
    return `dev:${text}`;
  },
  open: (text) => (text.startsWith('dev:') ? text.slice(4) : safeStorage.decryptString(Buffer.from(text, 'base64'))),
};

const state = () => ({
  ...controller.view,
  configured: Boolean(apiUrl),
  version: app.getVersion(),
  update,
  network: network?.view || null,
  openAtLogin: app.getLoginItemSettings().openAtLogin,
});

function showWindow() {
  if (!window) createWindow();
  window.show();
  window.focus();
}

// Matches the window buttons to the colour behind them.
const titleBar = () => ({
  color: '#00000000',
  symbolColor: controller.view.phase === 'connected' || nativeTheme.shouldUseDarkColors ? '#ffffff' : '#171528',
  height: 40,
});

function createWindow() {
  window = new BrowserWindow({
    width: 420,
    height: Math.min(690, screen.getPrimaryDisplay().workAreaSize.height),
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    icon,
    title: 'Node Connect',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#262142' : '#e4dff5',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBar(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) window.show(); });
  window.on('show', () => network?.start());
  window.on('hide', () => network?.stop());
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
}

function refresh() {
  if (window && !window.isDestroyed()) {
    window.webContents.send('state', state());
    if (process.platform === 'win32') window.setTitleBarOverlay(titleBar());
  }
  if (!tray) return;
  const connected = controller.view.phase === 'connected';
  tray.setToolTip(connected ? 'Node Connect: connected' : 'Node Connect: not connected');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Node Connect', click: showWindow },
    connected || controller.view.phase === 'problem' ? { label: 'Disconnect', click: () => controller.disconnect() }
      : { label: 'Connect', enabled: controller.view.phase === 'ready', click: () => controller.connect() },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

const notify = (title, body, always = false) => {
  if ((window?.isFocused() && !always) || !Notification.isSupported()) return;
  const note = new Notification({ title, body, icon });
  note.on('click', showWindow);
  note.show();
};

let lastPing = null; // the last response time on screen
const problemFacts = () => describe({ view: controller.view, network: network?.view, failures: forwarder.failures(), ping: lastPing, version: app.getVersion() });

const actions = {
  state: () => {},
  register: (email) => controller.register(String(email)),
  connect: () => { controller.connect(); },
  disconnect: () => { controller.disconnect(); },
  signOut: () => controller.signOut(),
  testSpeed: () => meter.test(),
  failures: () => forwarder.failures(),
  country: (code) => controller.chooseCountry(String(code)),
  problemFacts,
  // Exactly what was on screen is sent.
  reportProblem: ({ note, facts }) => controller.reportProblem(String(note).slice(0, 500), facts),
  privacySeen: () => controller.seePrivacy(),
  openAtLogin: (on) => app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] }),
  installUpdate: () => {
    if (update !== 'ready') return;
    quitting = true;
    autoUpdater.quitAndInstall(true, true);
  },
};

function watchForUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.on('update-downloaded', () => {
    update = 'ready';
    refresh();
  });
  autoUpdater.on('error', (error) => console.error('Update check failed:', error.message));
  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // reported by the error event
  check();
  setInterval(check, UPDATE_CHECK_EVERY);
}

async function start() {
  const store = createStore(path.join(app.getPath('userData'), 'settings.json'), vault);
  const told = new Map();
  forwarder = new Forwarder({
    internal: [new URL(apiUrl || 'http://localhost').hostname],
    // Pages often load pieces of other sites, so one message an hour for each is enough.
    onBlocked: (site) => {
      if (Date.now() - (told.get(site) || 0) < 3_600_000) return;
      told.set(site, Date.now());
      notify(`${site} is blocked`, 'Your admin blocked this website. Ask them if you need it for work.');
    },
  });
  const port = await forwarder.listen(store.get('port'));
  if (port !== store.get('port')) store.set({ port });

  const api = createApi(apiUrl, () => store.get('gateway'));
  const folder = app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(__dirname, '..', 'engine');
  controller = new Controller({
    api, forwarder, store, relayPort: port, laptop: process.platform === 'win32' ? new Laptop({ folder, checkUrl: api.ipUrl }) : null, version: app.getVersion(),
    deviceName: os.hostname().slice(0, 60) || 'Windows laptop',
  });

  let lastPhase = controller.view.phase;
  controller.on('change', (view) => {
    if (view.phase !== lastPhase) {
      if (lastPhase === 'connected' && view.phase === 'problem') notify('Connection lost', 'The internet on this laptop is paused. Reconnecting now.');
      if (lastPhase === 'connected' && view.phase === 'off') notify('Access turned off', 'Your admin turned off your access.');
      lastPhase = view.phase;
    }
    refresh();
  });
  if (process.platform === 'win32') {
    network = new Network({ folder });
    network.on('change', () => {
      controller.networkChanged();
      refresh();
    });
  }
  meter = createMeter({ controller, forwarder, speedUrl: api.speedUrl, testOwn: api.testOwn });
  setInterval(async () => {
    if (!window?.isVisible()) return;
    if (controller.view.phase === 'connected') {
      const stats = await meter.read();
      lastPing = stats.ping;
      window.webContents.send('stats', stats);
    } else if (network) window.webContents.send('stats', network.speed);
  }, 1000);
  nativeTheme.on('updated', refresh);
  controller.on('recorded', () => notify('Your admin can see website names', 'While you are connected, your admin can see which websites this laptop opens. Disconnect for personal use.', true));
  controller.on('approved', () => notify('You are approved', 'Open Node Connect and press Connect.'));

  ipcMain.handle('do', async (event, action, value) => {
    if (event.senderFrame !== window?.webContents.mainFrame || !Object.hasOwn(actions, action)) return { error: 'Not allowed.' };
    try {
      const result = await actions[action](value);
      return { state: state(), result };
    } catch (error) {
      return { error: error.message, state: state() };
    }
  });

  Menu.setApplicationMenu(null);
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32, height: 32 }));
  tray.on('click', showWindow);
  createWindow();
  refresh();
  if (apiUrl) controller.start();
  watchForUpdates();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('live.worknode.nodeconnect');
  app.on('second-instance', () => { if (controller) showWindow(); });
  let left = false;
  app.on('before-quit', (event) => {
    quitting = true;
    if (left || !controller) return;
    event.preventDefault();
    left = true;
    const saying = controller.leave();
    controller.close(); // the normal internet is back at once
    saying.finally(() => app.quit());
  });
  app.on('window-all-closed', () => {});
  app.whenReady().then(start).catch((error) => {
    console.error(error);
    require('electron').dialog.showErrorBox('Node Connect could not start', error.message);
    app.exit(1);
  });
}
