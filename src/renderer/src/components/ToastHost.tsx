import { useSyncExternalStore } from 'react';
import { dismissToast, getToasts, subscribeToasts } from '../lib/toast';
import { Icon } from './Icon';

const BORDER = { info: 'border-line', ok: 'border-ok/50', error: 'border-bad/60' } as const;

export function ToastHost() {
  const items = useSyncExternalStore(subscribeToasts, getToasts);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-md border bg-bg-2 px-3 py-2 text-sm shadow-lg shadow-black/40 ${BORDER[t.kind]}`}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'ok' ? 'check' : 'info'} size={15} className={`mt-0.5 shrink-0 ${t.kind === 'error' ? 'text-bad' : t.kind === 'ok' ? 'text-ok' : 'text-brand'}`} />
          <div className="min-w-0 flex-1 break-words">
            {t.title && <div className="font-medium">{t.title}</div>}
            <div className="text-ink-dim">{t.text}</div>
          </div>
          <button type="button" aria-label="Fechar aviso" className="text-ink-faint hover:text-ink" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
