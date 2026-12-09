import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { MesaEvents } from './types';

/** Assina um evento do main; o callback pode mudar sem reassinar. */
export function useMesaEvent<K extends keyof MesaEvents>(channel: K, cb: (p: MesaEvents[K]) => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => api().on(channel, (p) => ref.current(p)), [channel]);
}

export type LayoutMode = 'wide' | 'mid' | 'narrow';

export function useLayoutMode(): { mode: LayoutMode; width: number; height: number } {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = (): void => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const mode: LayoutMode = size.w >= 1440 ? 'wide' : size.w >= 1024 ? 'mid' : 'narrow';
  return { mode, width: size.w, height: size.h };
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  useMesaEvent('net:status', (p) => setOnline(p.online));
  return online;
}

export function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch { return initial; }
  });
  const set = useCallback((v: T) => {
    setValue(v);
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* armazenamento indisponível */ }
  }, [key]);
  return [value, set];
}

/** Relógio que atualiza a cada segundo enquanto `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}
