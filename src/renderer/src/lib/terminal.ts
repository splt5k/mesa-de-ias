import { useSyncExternalStore } from 'react';
import type { TerminalChunk } from './types';

const MAX_CHARS = 200_000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

export interface TermChunk { source: string; stream: TerminalChunk['stream']; text: string; at: number }
interface Buf { chunks: TermChunk[]; chars: number; version: number }

const bufs = new Map<string, Buf>();
const subs = new Set<() => void>();
let scheduled = false;
const EMPTY: TermChunk[] = [];

function notify(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => { scheduled = false; subs.forEach((f) => f()); }, 80);
}
function buf(key: string): Buf {
  let b = bufs.get(key);
  if (!b) { b = { chunks: [], chars: 0, version: 0 }; bufs.set(key, b); }
  return b;
}
function clean(text: string): string {
  return text.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
}

export const termKey = (meetingId: string, kind: 'ai' | 'ssh'): string => `${meetingId}:${kind}`;

export function appendChunk(c: TerminalChunk): void {
  const text = clean(c.text);
  if (!text) return;
  const b = buf(termKey(c.meetingId, c.provider === 'ssh' ? 'ssh' : 'ai'));
  b.chunks.push({ source: c.source, stream: c.stream, text, at: c.at });
  b.chars += text.length;
  while (b.chars > MAX_CHARS && b.chunks.length > 1) {
    const first = b.chunks.shift();
    if (first) b.chars -= first.text.length;
  }
  b.version++;
  notify();
}

export function clearBuffer(key: string, source?: string): void {
  const b = buf(key);
  b.chunks = source ? b.chunks.filter((c) => c.source !== source) : [];
  b.chars = b.chunks.reduce((n, c) => n + c.text.length, 0);
  b.version++;
  notify();
}

export function replaceBuffer(key: string, text: string, source: string): void {
  const b = buf(key);
  const t = clean(text).slice(-MAX_CHARS);
  b.chunks = t ? [{ source, stream: 'stdout', text: t, at: Date.now() }] : [];
  b.chars = t.length;
  b.version++;
  notify();
}

export function useTermChunks(key: string): TermChunk[] {
  useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb); }; },
    () => bufs.get(key)?.version ?? 0
  );
  // cópia rasa para que useMemo dependente enxergue a mudança
  const b = bufs.get(key);
  return b ? b.chunks.slice() : EMPTY;
}
