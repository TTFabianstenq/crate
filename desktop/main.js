// Crate for Windows: runs Crate's own small server and shows it in an app window.
'use strict';
const { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, screen, session, shell } = require('electron');
const fs = require('fs'), path = require('path');

const PORT = 4818, HOME = `http://localhost:${PORT}`; // not 4817, so the browser version can be open too
const test = process.argv.find(a => a.startsWith('--crate-data='));
app.setPath('userData', test ? path.resolve(test.slice(13)) : path.join(app.getPath('appData'), 'Crate'));

app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling'); // Crate handles play, next and previous keys itself

let win = null, small = null, smallSpot = null, song = { on: false, has: false }, keys = false;
// Big Windows text or scaling leaves less room, so the window never gets bigger than the screen it's on
let zoom = 1; const ZOOMS = [.8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const areaOf = b => (b && Number.isFinite(b.x) ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()).workArea;
const least = w => [Math.min(480, w.width), Math.min(420, w.height)];
function fit(b) { const w = areaOf(b), width = Math.min(b.width || 1360, w.width), height = Math.min(b.height || 860, w.height), o = { width, height }; if (Number.isFinite(b.x)) { o.x = Math.max(w.x, Math.min(b.x, w.x + w.width - width)); o.y = Math.max(w.y, Math.min(b.y, w.y + w.height - height)); } return o; }
function refit() { if (!win || small || win.isDestroyed()) return; const b = win.getNormalBounds(); win.setMinimumSize(...least(areaOf(b))); if (win.isMaximized() || win.isFullScreen()) return; const w = areaOf(b); if (b.width > w.width || b.height > w.height) win.setBounds(fit(b)); }
function setZoom(z) { if (!win || !ZOOMS.includes(z)) return; zoom = z; win.webContents.setZoomFactor(z); tell('zoom:' + z); }
const spotFile = () => path.join(app.getPath('userData'), 'window.json');
const mine = u => { try { return new URL(u).origin === HOME; } catch { return false; } };
const outside = u => { if (/^(https|mailto):/i.test(u)) shell.openExternal(u); };

function lastSpot() {
  try {
    const s = JSON.parse(fs.readFileSync(spotFile(), 'utf8')), b = s.bounds;
    if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return {};
    const on = screen.getAllDisplays().some(({ workArea: w }) => b.x < w.x + w.width - 80 && b.x + b.width > w.x + 80 && b.y >= w.y - 10 && b.y < w.y + w.height - 60);
    return on ? s : { bounds: { width: b.width, height: b.height }, max: s.max, zoom: s.zoom };
  } catch { return {}; }
}

// The page draws its own top bar, so leave room for the window buttons and let it be dragged.
const CSS = `
#top{-webkit-app-region:drag;padding-right:calc(150px/var(--zoom,1))!important;min-height:calc(48px/var(--zoom,1))}
#top button,#top .find,#menu,dialog,#full .shut{-webkit-app-region:no-drag}
#full .shut{top:56px!important}
#mini .strip{-webkit-app-region:drag}#mini button{-webkit-app-region:no-drag}`;
let symbol = '#f4f5fb';

// Taskbar buttons, drawn here so no picture files are needed
function glyph(kind) {
  let dark = true; try { dark = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme.shouldUseDarkColors; } catch {}
  const n = 32, b = Buffer.alloc(n * n * 4), c = dark ? 255 : 20;
  const inside = (x, y) => { if (kind === 'prev') x = n - x; const h = Math.abs(y - 16); return kind === 'pause' ? h < 10 && (x > 8 && x < 14 || x > 18 && x < 24) : kind === 'play' ? x > 9 && h < (26 - x) * .62 : x > 6 && h < (21 - x) * .7 || h < 10 && x > 22 && x < 26; };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let a = 0; for (let i = 0; i < 16; i++) if (inside(x + (i % 4 + .5) / 4, y + ((i >> 2) + .5) / 4)) a++; a /= 16; const k = (y * n + x) * 4; b[k] = b[k + 1] = b[k + 2] = Math.round(c * a); b[k + 3] = Math.round(255 * a); }
  return nativeImage.createFromBitmap(b, { width: n, height: n, scaleFactor: 2 });
}
const tell = x => { if (win) win.webContents.send('do', x); };
function taskbar() {
  if (!win) return; const flags = song.has ? [] : ['disabled'];
  win.setThumbarButtons([{ icon: glyph('prev'), tooltip: 'Previous', flags, click: () => tell('prev') }, { icon: glyph(song.on ? 'pause' : 'play'), tooltip: song.on ? 'Pause' : 'Play', flags, click: () => tell('toggle') }, { icon: glyph('next'), tooltip: 'Next', flags, click: () => tell('next') }]);
}
const ours = e => win && e.sender === win.webContents && mine(e.senderFrame ? e.senderFrame.url : '');
ipcMain.on('state', (e, x) => {
  if (!ours(e) || !x || typeof x !== 'object') return; song = { on: x.on === true, has: x.has === true }; try { taskbar(); } catch {}
  if (song.has && !keys) { keys = true; for (const [k, v] of [['MediaPlayPause', 'toggle'], ['MediaNextTrack', 'next'], ['MediaPreviousTrack', 'prev']]) try { globalShortcut.register(k, () => tell(v)); } catch {} }
});
ipcMain.on('mini', (e, on) => {
  if (!ours(e) || !!small === (on === true)) return;
  if (on === true) {
    small = { bounds: win.getNormalBounds(), max: win.isMaximized() }; if (win.isFullScreen()) win.setFullScreen(false); if (small.max) win.unmaximize();
    const w = screen.getDisplayMatching(small.bounds).workArea, size = { width: 372, height: 336 }; win.setMinimumSize(300, 330); win.setMaximizable(false);
    win.setBounds(smallSpot || { x: w.x + w.width - size.width - 16, y: w.y + w.height - size.height - 16, ...size }); win.setAlwaysOnTop(true); win.webContents.setZoomFactor(1); tell('zoom:' + zoom);
  } else {
    const back = small; smallSpot = win.getBounds(); small = null; win.setAlwaysOnTop(false); win.setMaximizable(true); win.setMinimumSize(...least(areaOf(back.bounds))); win.setBounds(fit(back.bounds)); if (back.max) win.maximize(); setZoom(zoom);
  }
  win.setTitleBarOverlay({ color: '#00000000', symbolColor: symbol, height: small ? 36 : 48 });
});
ipcMain.on('zoom', (e, z) => { if (ours(e)) setZoom(z); });

function openWindow() {
  const spot = lastSpot(), size = fit(spot.bounds || { width: 1360, height: 860 }), [minWidth, minHeight] = least(areaOf(spot.bounds)); if (ZOOMS.includes(spot.zoom)) zoom = spot.zoom;
  win = new BrowserWindow({
    ...size, minWidth, minHeight, show: false, title: 'Crate', backgroundColor: '#0b0b0d', icon: path.join(__dirname, 'crate.ico'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f4f5fb', height: 48 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false }
  });
  if (spot.max) win.maximize();
  const page = win.webContents;
  page.on('dom-ready', () => { if (small) { const back = small; small = null; win.setAlwaysOnTop(false); win.setMaximizable(true); win.setMinimumSize(...least(areaOf(back.bounds))); win.setBounds(fit(back.bounds)); win.setTitleBarOverlay({ color: '#00000000', symbolColor: symbol, height: 48 }); } page.insertCSS(CSS); setZoom(zoom); });
  page.on('did-change-theme-color', (e, c) => { // window buttons stay readable on every theme
    if (!/^#[0-9a-f]{6}$/i.test(c || '')) return;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    win.setTitleBarOverlay({ color: '#00000000', symbolColor: r * .3 + g * .59 + b * .11 > 140 ? '#14161d' : '#f4f5fb', height: small ? 36 : 48 }); symbol = r * .3 + g * .59 + b * .11 > 140 ? '#14161d' : '#f4f5fb'; win.setBackgroundColor(c);
  });
  page.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  page.on('will-navigate', (e, url) => { if (!mine(url)) { e.preventDefault(); outside(url); } });
  page.on('before-input-event', (e, k) => {
    if (k.type !== 'keyDown') return; const key = k.key.toLowerCase(), z = ZOOMS.indexOf(zoom);
    if (k.key === 'F11') win.setFullScreen(!win.isFullScreen());
    else if (k.control && !k.alt && key === 'r') page.reload();
    else if (k.control && !k.alt && (key === '=' || key === '+')) setZoom(ZOOMS[Math.min(ZOOMS.length - 1, z + 1)]);
    else if (k.control && !k.alt && key === '-') setZoom(ZOOMS[Math.max(0, z - 1)]);
    else if (k.control && !k.alt && key === '0') setZoom(1);
    else return;
    e.preventDefault();
  });
  page.on('render-process-gone', (e, d) => { if (d.reason !== 'clean-exit' && win) page.reload(); });
  win.once('ready-to-show', () => { win.show(); try { taskbar(); } catch {} }); win.on('show', () => { try { taskbar(); } catch {} });
  win.on('close', () => { try { fs.writeFileSync(spotFile(), JSON.stringify({ ...(small || { bounds: win.getNormalBounds(), max: win.isMaximized() }), zoom })); } catch {} });
  win.on('closed', () => { win = null; });
  win.on('moved', refit); win.loadURL(HOME + '/');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (e, argv) => { const x = (argv.find(a => a.startsWith('--do=')) || '').slice(5); if (['toggle', 'next', 'prev'].includes(x)) return tell(x); if (win) { if (win.isMinimized()) win.restore(); win.focus(); if (x === 'mini') tell('mini'); } });
  app.on('window-all-closed', () => app.quit()); app.on('will-quit', () => globalShortcut.unregisterAll());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    screen.on('display-metrics-changed', refit); screen.on('display-removed', refit);
    const tidy = async () => { try { if (await session.defaultSession.getCacheSize() > 100 * 1024 * 1024) await session.defaultSession.clearCache(); } catch {} }; // saved covers and player files can't fill up the disk. Music, playlists and accounts aren't in here
    tidy(); setInterval(tidy, 18e5);
    try { app.setUserTasks([['Play or pause', 'toggle'], ['Next song', 'next'], ['Previous song', 'prev'], ['Mini player', 'mini']].map(([title, x]) => ({ program: process.execPath, arguments: '--do=' + x, title, description: title, iconPath: process.execPath, iconIndex: 0 }))); } catch {}
    const ok = (p, from) => p === 'fullscreen' || p === 'notifications' && mine(from) || p === 'clipboard-sanitized-write' && mine(from);
    session.defaultSession.setPermissionRequestHandler((wc, p, done, d) => done(ok(p, d.requestingUrl)));
    session.defaultSession.setPermissionCheckHandler((wc, p, origin) => ok(p, origin));
    process.env.CRATE_PORT = String(PORT); process.env.CRATE_NO_OPEN = '1';
    process.argv.push('--data=' + path.join(app.getPath('userData'), 'crate-data'));
    const sorry = e => { dialog.showErrorBox("Crate couldn't start", e.code === 'EADDRINUSE' ? 'Another program is using the spot Crate needs. Restart your PC, then open Crate again.' : String(e.message || e)); app.exit(1); };
    try { const server = require('./server.js'); server.once('listening', openWindow); server.once('error', sorry); } catch (e) { sorry(e); }
  });
}
