import { useEffect, useRef, useState } from 'react';
import { api, run } from '../lib/api';
import { useMesaEvent } from '../lib/hooks';
import { replaceBuffer, termKey, useTermChunks } from '../lib/terminal';
import type { SshCreds, SshStatus } from '../lib/types';
import { Button, Field, Toggle, inputCls } from './ui';

export function SshPanel({ meetingId }: { meetingId: string }) {
  const key = termKey(meetingId, 'ssh');
  const chunks = useTermChunks(key);
  const [status, setStatus] = useState<SshStatus>({ connected: false, host: '', username: '' });
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [useKey, setUseKey] = useState(false);
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    api().sshStatus(meetingId).then((s) => { if (alive) setStatus(s); }).catch(() => undefined);
    api().sshBuffer(meetingId).then((b) => { if (alive && b) replaceBuffer(key, b, 'ssh'); }).catch(() => undefined);
    return () => { alive = false; };
  }, [meetingId, key]);
  useMesaEvent('ssh:status', (p) => { if (p.meetingId === meetingId) setStatus(p.status); });
  useEffect(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, [chunks]);

  const connect = async (): Promise<void> => {
    const creds: SshCreds = { host: host.trim(), port: Number(port) || 22, username: user.trim() };
    if (useKey) { creds.privateKey = privateKey; if (passphrase) creds.passphrase = passphrase; } else creds.password = password;
    setBusy(true);
    const r = await run(api().sshConnect(meetingId, creds));
    setBusy(false);
    if (r.ok) { setPassword(''); setPrivateKey(''); setPassphrase(''); }
  };

  const send = (): void => {
    if (!line) return;
    void api().sshInput(meetingId, `${line}\n`);
    setLine('');
  };

  if (!status.connected) {
    return (
      <form className="h-full overflow-y-auto p-3" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <div className="grid max-w-3xl grid-cols-2 gap-3 md:grid-cols-4">
          <div className="col-span-2"><Field label="Host"><input className={inputCls} value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" /></Field></div>
          <Field label="Porta"><input className={inputCls} value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" /></Field>
          <Field label="Usuário"><input className={inputCls} value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></Field>
          <div className="col-span-2 flex items-center gap-2 md:col-span-4">
            <Toggle checked={useKey} onChange={setUseKey} label="Usar chave privada" /> <span className="text-xs text-ink-dim">Autenticar com chave privada</span>
          </div>
          {useKey ? (
            <>
              <div className="col-span-2 md:col-span-3"><Field label="Chave privada (PEM)"><textarea className={`${inputCls} h-20 font-mono text-xs`} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} /></Field></div>
              <Field label="Senha da chave (opcional)"><input className={inputCls} type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="off" /></Field>
            </>
          ) : (
            <div className="col-span-2"><Field label="Senha"><input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" /></Field></div>
          )}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="primary" type="submit" busy={busy} disabled={!host.trim() || !user.trim()}>Conectar</Button>
          <span className="text-[11px] text-ink-faint">As credenciais ficam só neste formulário e não são salvas.</span>
        </div>
      </form>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <span className="h-2 w-2 rounded-full bg-ok" />
        <span className="font-mono">{status.username}@{status.host}</span>
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" onClick={() => void api().sshInput(meetingId, '\x03')} title="Enviar Ctrl+C">Ctrl+C</Button>
          <Button size="sm" variant="danger" onClick={() => void run(api().sshDisconnect(meetingId))}>Desconectar</Button>
        </span>
      </div>
      <div ref={box} className="min-h-0 flex-1 overflow-auto bg-bg-0 p-3 font-mono text-[12px] leading-relaxed">
        {chunks.map((c, i) => <span key={i} className={`whitespace-pre-wrap break-all ${c.stream === 'stderr' ? 'text-bad/90' : c.stream === 'info' ? 'text-ink-faint' : ''}`}>{c.text}</span>)}
      </div>
      <div className="flex items-center gap-2 border-t border-line px-3 py-1.5">
        <span className="font-mono text-xs text-ink-faint">$</span>
        <input
          className="min-w-0 flex-1 bg-transparent font-mono text-xs focus:outline-none" placeholder="Digite um comando e pressione Enter"
          value={line} onChange={(e) => setLine(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send(); }} autoComplete="off" spellCheck={false}
        />
      </div>
    </div>
  );
}
