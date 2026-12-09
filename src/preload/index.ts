import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { MesaApi, MesaEvents } from '../shared/api';
import { METHODS, WEB_METHODS } from '../shared/channels';

const api: Record<string, unknown> = {};
for (const k of Object.keys(METHODS)) api[k] = (...a: unknown[]) => ipcRenderer.invoke(`mesa:${k}`, ...a);
const web: Record<string, unknown> = {};
for (const k of Object.keys(WEB_METHODS)) web[k] = (...a: unknown[]) => ipcRenderer.invoke(`mesa:web.${k}`, ...a);
api.web = web;
api.pathForFile = (f: File) => webUtils.getPathForFile(f);
api.on = <K extends keyof MesaEvents>(ch: K, cb: (p: MesaEvents[K]) => void) => {
  const h = (_: unknown, p: MesaEvents[K]) => cb(p);
  ipcRenderer.on(`mesa:evt:${ch}`, h);
  return () => ipcRenderer.removeListener(`mesa:evt:${ch}`, h);
};
contextBridge.exposeInMainWorld('mesa', api as unknown as MesaApi);
