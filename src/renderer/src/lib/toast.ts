export type ToastKind = 'info' | 'ok' | 'error';
export interface ToastItem { id: number; kind: ToastKind; title?: string; text: string }

let items: ToastItem[] = [];
let seq = 0;
const subs = new Set<() => void>();

function emit(): void { subs.forEach((f) => f()); }

export function dismissToast(id: number): void {
  items = items.filter((t) => t.id !== id);
  emit();
}

function push(kind: ToastKind, text: string, title?: string): void {
  const id = ++seq;
  items = [...items.slice(-4), { id, kind, text, title }];
  emit();
  setTimeout(() => dismissToast(id), kind === 'error' ? 9000 : 4500);
}

export const toast = {
  info: (text: string, title?: string): void => push('info', text, title),
  ok: (text: string, title?: string): void => push('ok', text, title),
  error: (text: string, title?: string): void => push('error', text, title)
};

export function subscribeToasts(cb: () => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}
export function getToasts(): ToastItem[] { return items; }
