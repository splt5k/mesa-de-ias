import { app, BrowserWindow, dialog, ipcMain, Notification, screen, shell } from 'electron';
import { dirname, join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { resolvePortablePaths } from '../core/storage/paths';
import { MesaCore } from './services';
import { WebManager } from './web';
import { METHODS, WEB_METHODS } from '../shared/channels';
import type { MesaEvents } from '../shared/api';

// ---- diretórios portable: tudo ao lado do .exe (nunca em %TEMP%); userData dentro do pendrive
const paths = resolvePortablePaths({ devRoot: app.isPackaged ? dirname(process.execPath) : process.cwd() });
app.setPath('userData', paths.appStateDir);
app.setPath('sessionData', join(paths.appStateDir, 'session'));
app.setPath('logs', join(paths.appStateDir, 'logs'));
app.setPath('crashDumps', join(paths.appStateDir, 'crashes'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
const send = <K extends keyof MesaEvents>(ch: K, payload: MesaEvents[K]) => {
  if (win && !win.isDestroyed()) win.webContents.send(`mesa:evt:${ch}`, payload);
  if (ch === 'notify' && win && !win.isFocused() && Notification.isSupported()) new Notification(payload as { title: string; body: string }).show();
};

const iconPath = [join(__dirname, '../../assets/icon.png'), join(process.resourcesPath ?? '', 'app.asar', 'assets', 'icon.png')].find((p) => existsSync(p));

const web = new WebManager(() => win, (s) => send('web:state', s), () => void core.onWebPageChanged());
const core = new MesaCore(paths, { nodeExec: process.execPath, nodeIsElectron: true }, {
  send,
  web,
  version: app.getVersion(),
  saveDialog: async (name, ext) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    return r.canceled ? null : r.filePath ?? null;
  },
  exportPdfHtml: async (file, html) => {
    const pdfWin = new BrowserWindow({
      show: false, width: 900, height: 1200,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    try {
      await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const data = await pdfWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 }
      });
      writeFileSync(file, data);
      void shell.openPath(file);
    } finally {
      if (!pdfWin.isDestroyed()) pdfWin.destroy();
    }
  }
});

// ---- registro IPC: cada método do contrato vira um handler; tudo exige cofre desbloqueado, exceto o fluxo de acesso
const OPEN = new Set(['appState', 'setup', 'unlock', 'resetLocalAccess', 'getSettings', 'openExternal']);
const target = core as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const k of Object.keys(METHODS)) {
  ipcMain.handle(`mesa:${k}`, async (_e, ...args: unknown[]) => {
    if (!OPEN.has(k) && !core.isUnlocked()) return k.startsWith('list') || k === 'getMeeting' ? Promise.reject(new Error('Aplicativo bloqueado.')) : { ok: false, error: 'Aplicativo bloqueado.' };
    switch (k) {
      case 'openExternal': {
        const u = String(args[0]);
        if (/^https?:\/\//i.test(u)) await shell.openExternal(u);
        return;
      }
      case 'pickFiles': {
        const kind = args[0] as 'arquivos' | 'pasta' | 'imagens';
        const r = await dialog.showOpenDialog(win!, {
          properties: kind === 'pasta' ? ['openDirectory'] : ['openFile', 'multiSelections'],
          filters: kind === 'imagens' ? [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] : undefined
        });
        return r.canceled ? [] : r.filePaths;
      }
      case 'lock':
        return core.lock('manual');
      default:
        return target[k](...args);
    }
  });
}
const webBridge = web as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const k of Object.keys(WEB_METHODS)) {
  ipcMain.handle(`mesa:web.${k}`, async (_e, ...args: unknown[]) => {
    if (!core.isUnlocked()) return { ok: false, error: 'Aplicativo bloqueado.' };
    if (k === 'sendPage') return core.sendPage(args[0] as string, false);
    if (k === 'sendSelection') return core.sendPage(args[0] as string, true);
    if (k === 'syncActive') return core.syncActive(args[0] as string, !!args[1]);
    return webBridge[k](...args);
  });
}

// ---- bloqueio automático por inatividade (qualquer entrada na janela reinicia o relógio)
let lastActivity = Date.now();
setInterval(() => {
  const min = core.isUnlocked() ? core.getSettings().autoLockMinutes : 0;
  if (min > 0 && Date.now() - lastActivity > min * 60_000) {
    lastActivity = Date.now();
    core.lock('inatividade');
  }
}, 15_000).unref();

function clampBounds(b: { width: number; height: number; x?: number; y?: number }) {
  const area = screen.getDisplayMatching({ x: b.x ?? 0, y: b.y ?? 0, width: b.width, height: b.height }).workArea;
  const width = Math.min(Math.max(b.width, 860), area.width);
  const height = Math.min(Math.max(b.height, 600), area.height);
  let x = b.x, y = b.y;
  if (x === undefined || y === undefined || x < area.x - 20 || y < area.y - 20 || x + 100 > area.x + area.width || y + 100 > area.y + area.height) {
    x = area.x + Math.round((area.width - width) / 2);
    y = area.y + Math.round((area.height - height) / 2);
  }
  return { width, height, x, y };
}

function createWindow() {
  const saved = core.getSettings().window;
  win = new BrowserWindow({
    ...clampBounds(saved), minWidth: 860, minHeight: 600, backgroundColor: '#0d1117', title: 'Mesa de IAs', icon: iconPath, show: true, autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  win.removeMenu();
  const isAppOrigin = (url: string) => !url || url.startsWith('file://') || url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1');
  win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc?.getURL?.() || '';
    if ((permission === 'media' || permission === 'mediaKeySystem') && isAppOrigin(url)) return callback(true);
    callback(permission === 'clipboard-read' && isAppOrigin(url));
  });
  win.webContents.session.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (permission === 'media' && isAppOrigin(requestingOrigin)) return true;
    return false;
  });
  if (saved.maximized) win.maximize();
  win.once('ready-to-show', () => win?.show());
  win.webContents.on('before-input-event', () => { lastActivity = Date.now(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:') && !url.startsWith('http://localhost')) e.preventDefault(); });
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit' && win && !win.isDestroyed()) win.reload();
  });
  const saveBounds = () => {
    if (!win || win.isDestroyed() || !core.isUnlocked()) return;
    const maximized = win.isMaximized();
    const b = win.getNormalBounds();
    core.saveSettings({ window: { width: b.width, height: b.height, x: b.x, y: b.y, maximized } });
  };
  win.on('close', saveBounds);
  win.on('closed', () => { win = null; });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  core.boot();
  createWindow();
  if (paths.fallback) setTimeout(() => send('notify', { title: 'Modo portable em fallback', body: `Não foi possível gravar ao lado do executável; os dados estão em ${paths.root}.` }), 2500);
  ipcMain.on('mesa:notify-os', (_e, p: { title: string; body: string }) => new Notification(p).show());
});

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  try {
    web.destroy();
    core.shutdown(); // mata árvores de processos, re-criptografa a sessão e apaga data/.session-runtime
  } finally {
    app.exit(0);
  }
});
app.on('window-all-closed', () => app.quit());
