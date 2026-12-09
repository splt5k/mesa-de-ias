import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { resolvePortablePaths } from '../core/storage/paths';

const paths = resolvePortablePaths({ devRoot: process.cwd() });
app.setPath('userData', paths.appStateDir);
app.setPath('sessionData', paths.appStateDir);

if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1280, height: 800, icon: join(__dirname, '../../assets/icon.png') });
  win.loadURL('data:text/html,<h1>Mesa de IAs</h1>');
});
