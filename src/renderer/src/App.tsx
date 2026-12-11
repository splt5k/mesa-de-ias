import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { AuthGate } from './components/AuthGate';
import { Logo } from './components/Logo';
import { ToastHost } from './components/ToastHost';
import { api, errMsg, hasMesa } from './lib/api';
import { useMesaEvent } from './lib/hooks';
import { appendChunk } from './lib/terminal';
import { toast } from './lib/toast';
import type { AppState } from './lib/types';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <Logo size={48} />
          <h1 className="text-base font-semibold text-bad">Erro ao renderizar a interface</h1>
          <pre className="max-h-48 max-w-xl overflow-auto rounded-lg border border-bad/40 bg-bg-2 p-3 text-left font-mono text-xs text-ink-dim">
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-brand px-4 py-1.5 text-xs font-medium text-white hover:opacity-90"
          >
            Recarregar tela
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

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
  return <ErrorBoundary><Root /></ErrorBoundary>;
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
