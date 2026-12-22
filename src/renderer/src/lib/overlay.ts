import { useEffect, useRef, useSyncExternalStore } from 'react';

// Pilha de overlays (modais, lightbox, drawers). Esc fecha só o do topo.
// A contagem também esconde a view nativa do navegador para não cobrir a UI.
const stack: number[] = [];
let seq = 0;
const subs = new Set<() => void>();
const emit = (): void => subs.forEach((f) => f());

export function useOverlay(open: boolean, onEsc?: () => void): void {
  const escRef = useRef(onEsc);
  escRef.current = onEsc;
  useEffect(() => {
    if (!open) return;
    const id = ++seq;
    stack.push(id);
    emit();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && stack[stack.length - 1] === id) {
        e.stopPropagation();
        escRef.current?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      emit();
    };
  }, [open]);
}

export function useOverlayCount(): number {
  return useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb); }; },
    () => stack.length
  );
}

export function hasOpenOverlay(): boolean { return stack.length > 0; }
