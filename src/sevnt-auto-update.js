// SEVNT Studio — in-app auto-update (electron-updater over electron-builder.yml's
// `publish: github` feed, see tracker-bundle.js for the sibling "download +
// verify + install" pattern already used for Smart Face Tracking).
//
// src/main.js (SOCL, obfuscated, NOT modified) owns the OLD 'check-update' /
// 'open-download-page' channels, which only compare versions and open the
// browser. This module is deliberately on its OWN channel names
// ('sevnt:autoUpdate:*') so it never collides with those, or with main.js's
// duplicate-handler patch in sevnt-main.js (step 8) which would otherwise let
// main.js's own registration silently win on a shared channel name.
//
// Rewritten from scratch (not derived from SOCL's obfuscated code).

'use strict';

const { ipcMain, app, BrowserWindow } = require('electron');

// [MAC-UNSIGNED-GATE] electron-updater's install step (quitAndInstall) needs
// the app to be code-signed + notarized on macOS, or Gatekeeper blocks the
// self-replace and the user is left staring at a stuck/failed install —
// worse than never offering it. electron-builder.yml has no `identity`/
// notarization config yet (no Apple Developer cert), so this whole module
// stays inert on darwin until that is set up: every handler below returns
// 'mac_unsigned_unsupported' and the renderer falls back to the OLD "buka
// halaman unduhan" flow, same as it already does for 'updater_unavailable'.
// Remove this gate once electron-builder.yml has mac code signing configured.
const MAC_UNSUPPORTED = process.platform === 'darwin';

let autoUpdater = null;
if (!MAC_UNSUPPORTED) {
  try {
    // Not present in a dev checkout until `npm install` has run — degrade to
    // "unavailable" rather than crashing app startup.
    ({ autoUpdater } = require('electron-updater'));
  } catch { /* electron-updater not installed */ }
}

function broadcast(data) {
  for (const win of BrowserWindow.getAllWindows()) {
    try { win.webContents.send('sevnt:autoUpdate:progress', data); } catch { /* window closing */ }
  }
}

let wired = false;
function wireOnce() {
  if (wired || !autoUpdater) return;
  wired = true;
  autoUpdater.autoDownload = false;        // user clicks "Unduh & pasang" explicitly
  autoUpdater.autoInstallOnAppQuit = false; // install only via explicit "Pasang sekarang"
  autoUpdater.on('error', (err) => broadcast({ phase: 'error', error: err?.message || String(err) }));
  // [UPDATE-AVAILABLE] Fires from BOTH the explicit "Cek update" button's
  // checkForUpdates() call AND the silent startup check below — one event,
  // one renderer listener (registered once, outside Settings) drives the
  // always-on notification banner regardless of which triggered it.
  autoUpdater.on('update-available', (info) => broadcast({
    phase: 'available',
    version: info?.version || null,
    releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : (Array.isArray(info?.releaseNotes) ? (info.releaseNotes[0]?.note || '') : ''),
    size: (info?.files && info.files[0] && info.files[0].size) || null,
  }));
  autoUpdater.on('download-progress', (p) => broadcast({
    phase: 'downloading',
    percent: p.percent || 0,
    transferred: p.transferred || 0,
    total: p.total || 0,
    bytesPerSecond: p.bytesPerSecond || 0,
  }));
  autoUpdater.on('update-downloaded', (info) => broadcast({ phase: 'downloaded', version: info?.version || null }));
}
wireOnce();

// [STARTUP-AUTO-CHECK] Silent check a few seconds after launch so a new
// version surfaces as a notification without the user ever opening Settings.
// Delayed so it never competes with app/engine startup for bandwidth/CPU.
// Errors are swallowed here — the 'error' listener above would otherwise
// broadcast a "gagal cek update" toast on every launch with no internet,
// which no one asked for; the explicit button still shows its own errors
// because it reads this same ipcMain.handle's return value, not this path.
if (app.isPackaged && autoUpdater && !MAC_UNSUPPORTED) {
  app.whenReady().then(() => {
    setTimeout(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 8000);
  }).catch(() => {});
}

// [DEV-NO-FEED] checkForUpdates() throws in an unpackaged dev run (no
// app-update.yml, since that file is only written by electron-builder at
// package time) — report a clean "dev_mode" code instead of an unreadable
// ENOENT so the renderer can fall back to the old GitHub-page button.
ipcMain.handle('sevnt:autoUpdate:check', async () => {
  if (MAC_UNSUPPORTED) return { ok: false, error: 'mac_unsigned_unsupported' };
  if (!autoUpdater) return { ok: false, error: 'updater_unavailable' };
  if (!app.isPackaged) return { ok: false, error: 'dev_mode' };
  try {
    const result = await autoUpdater.checkForUpdates();
    const info = result && result.updateInfo;
    const latest = info && info.version;
    const current = app.getVersion();
    return { ok: true, hasUpdate: !!latest && latest !== current, latest: latest || null, current };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
});

ipcMain.handle('sevnt:autoUpdate:download', async () => {
  if (!autoUpdater) return { ok: false, error: 'updater_unavailable' };
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (e) {
    broadcast({ phase: 'error', error: e?.message || String(e) });
    return { ok: false, error: e?.message || String(e) };
  }
});

// Restarts the app into the new installer. isSilent=false so NSIS still shows
// its own progress (matches the existing non-oneClick installer UX); the
// second argument re-launches the app once installed.
ipcMain.handle('sevnt:autoUpdate:install', async () => {
  if (!autoUpdater) return { ok: false, error: 'updater_unavailable' };
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
  return { ok: true };
});

module.exports = {};
