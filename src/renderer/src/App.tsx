import { useCallback, useEffect, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { Logo } from './components/Logo';
import { ToastHost } from './components/ToastHost';
import { api, errMsg, hasMesa } from './lib/api';
import { useMesaEvent } from './lib/hooks';
import { appendChunk } from './lib/terminal';
import { toast } from './lib/toast';
import type { AppState } from './lib/types';

export function App() {
  if (!hasMesa()) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Logo size={64} />
        <h1 className="text-lg font-semibold">Mesa de IAs</h1>
        <p className="text-sm text-ink-dim">Execute dentro do Electron. A ponte <code className="font-mono">window.mesa</code> não está disponível neste ambiente.</p>
      </div>
    );
  }
  return <Root />;
}

function Root() {
  const [state, setState] = useState<AppState | null>(null);

  const refresh = useCallback(async () => {
    try { setState(await api().appState()); } catch (e) { toast.error(errMsg(e)); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => api().on('terminal:data', appendChunk), []);
  useMesaEvent('app:locked', () => setState((s) => (s ? { ...s, locked: true } : s)));
  useMesaEvent('notify', (n) => toast.info(n.body, n.title));

  return (
    <>
      {state ? <AuthGate state={state} onRefresh={refresh} /> : <div className="flex h-full items-center justify-center text-sm text-ink-faint">Carregando...</div>}
      <ToastHost />
    </>
  );
}
