import { useState, type FormEvent } from 'react';
import { api, run } from '../lib/api';
import { Logo } from './Logo';
import { ConfirmModal } from './Modal';
import { Button, Field, Notice, inputCls } from './ui';

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto bg-bg-0 p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <Logo size={72} />
          <h1 className="text-xl font-semibold tracking-tight">Mesa de IAs</h1>
        </div>
        <div className="rounded-lg border border-line bg-bg-1 p-5 shadow-xl shadow-black/30">{children}</div>
      </div>
    </div>
  );
}

export function SetupScreen({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!name.trim()) return setErr('Informe seu nome.');
    if (pw.length < 6) return setErr('A senha precisa ter ao menos 6 caracteres.');
    if (pw !== pw2) return setErr('A confirmação não confere com a senha.');
    setErr('');
    setBusy(true);
    const r = await run(api().setup(name.trim(), pw));
    setBusy(false);
    if (r.ok) onDone();
  };

  return (
    <Shell>
      <h2 className="mb-1 text-base font-semibold">Configuração inicial</h2>
      <p className="mb-4 text-xs leading-relaxed text-ink-dim">
        Defina o proprietário e uma senha local. A senha protege o cofre de sessões das IAs neste aplicativo portátil.
      </p>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <Field label="Seu nome"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" /></Field>
        <Field label="Senha"><input className={inputCls} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Confirmar senha"><input className={inputCls} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" /></Field>
        {err && <p className="text-xs text-bad" role="alert">{err}</p>}
        <Button variant="primary" className="w-full" busy={busy} type="submit">Criar acesso</Button>
      </form>
    </Shell>
  );
}

export function LockScreen({ ownerName, onUnlocked, onReset }: { ownerName: string; onUnlocked: () => void; onReset: () => void }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [forgot, setForgot] = useState(false);
  const [resetting, setResetting] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!pw) return;
    setBusy(true);
    setErr('');
    try {
      const r = await api().unlock(pw);
      if (r.ok) { setPw(''); onUnlocked(); } else setErr(r.error ?? 'Senha incorreta.');
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally { setBusy(false); }
  };

  const reset = async (): Promise<void> => {
    setResetting(true);
    const r = await run(api().resetLocalAccess(), 'Acesso local redefinido. Defina uma nova senha.');
    setResetting(false);
    if (r.ok) { setForgot(false); onReset(); }
  };

  return (
    <Shell>
      <h2 className="mb-1 text-base font-semibold">Mesa bloqueada</h2>
      <p className="mb-4 text-xs text-ink-dim">{ownerName ? `Olá, ${ownerName}. ` : ''}Digite sua senha para continuar.</p>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <Field label="Senha"><input className={inputCls} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="current-password" /></Field>
        {err && <p className="text-xs text-bad" role="alert">{err}</p>}
        <Button variant="primary" className="w-full" busy={busy} type="submit">Desbloquear</Button>
      </form>
      <button type="button" className="mt-4 w-full text-center text-xs text-ink-dim underline underline-offset-2 hover:text-ink" onClick={() => setForgot(true)}>
        Esqueci a senha
      </button>
      {forgot && (
        <ConfirmModal
          title="Redefinir acesso local" confirmLabel="Redefinir acesso" danger busy={resetting}
          onConfirm={() => void reset()} onClose={() => setForgot(false)}
        >
          <p className="mb-3">A senha não pode ser recuperada. A redefinição local faz o seguinte:</p>
          <Notice tone="warn" className="mb-3">
            Apaga a senha e o <strong>cofre de sessões</strong> das IAs (você precisará conectar Claude, Codex e Gemini novamente).
          </Notice>
          <p>As reuniões e o histórico são <strong>mantidos</strong>. Depois da redefinição você cria uma nova senha.</p>
        </ConfirmModal>
      )}
    </Shell>
  );
}
