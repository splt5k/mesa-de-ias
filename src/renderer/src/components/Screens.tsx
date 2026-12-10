import { useEffect, useState, type ReactNode } from 'react';
import { api, errMsg, run } from '../lib/api';
import { CONNECTION_LABEL, CONNECTION_TONE } from '../lib/format';
import { toast } from '../lib/toast';
import {
  type AppSettings, type AppState, type Effort, type MeetingLimits, type ProviderInfo, type ProviderPrefs
} from '../lib/types';
import { Icon } from './Icon';
import { LimitsForm } from './LimitsForm';
import { Badge, Button, Field, Notice, ProviderBadge, SectionTitle, Toggle, inputCls } from './ui';

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-5">
      <div className="mx-auto w-full max-w-3xl">
        <h1 className="mb-4 text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

// ---------------- Conexões ----------------
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

function Cap({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={`flex items-center gap-1.5 text-xs ${ok ? 'text-ok' : 'text-ink-dim'}`}>
      <Icon name={ok ? 'check' : 'x'} size={13} /> {label}: {ok ? 'suportado' : 'NÃO suportado'}
    </li>
  );
}

function ProviderCard({ info, onChanged }: { info: ProviderInfo; onChanged: () => void }) {
  const [prefs, setPrefs] = useState<ProviderPrefs>(info.prefs);
  const [catalog, setCatalog] = useState(info.prefs.models.join('\n'));
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState('');
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [testMsg, setTestMsg] = useState('');

  useEffect(() => { setPrefs(info.prefs); setCatalog(info.prefs.models.join('\n')); }, [info.prefs]);
  useEffect(() => {
    if (!waitingLogin) return;
    if (info.state === 'conectado') {
      setWaitingLogin(false);
      toast.ok(`${info.label} conectado!`);
      return;
    }
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      onChanged();
      if (tries >= 30) setWaitingLogin(false);
    }, 3000);
    return () => clearInterval(t);
  }, [waitingLogin, info.state, info.label, onChanged]);

  const step = async (name: string, fn: () => Promise<{ ok: boolean }>): Promise<void> => {
    setBusy(name);
    await fn();
    setBusy('');
    onChanged();
  };

  const editedModels = catalog.split('\n').map((m) => m.trim()).filter(Boolean);
  const dirty = JSON.stringify({ ...prefs, models: editedModels }) !== JSON.stringify(info.prefs);
  const caps = info.capabilities;
  const connected = info.state === 'conectado';

  return (
    <article className="rounded-lg border border-line bg-bg-1 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <ProviderBadge provider={info.id} />
            <h2 className="text-sm font-semibold">{info.label}</h2>
            <Badge tone={CONNECTION_TONE[info.state]}>{CONNECTION_LABEL[info.state]}</Badge>
          </div>
          <p className="mt-1 truncate text-xs text-ink-dim">
            {info.account || info.detail || (connected ? 'Pronto para uso' : 'Clique em Conectar para autenticar')}
          </p>
          {info.quota && (info.quota.fiveHourPct !== undefined || info.quota.weeklyPct !== undefined) && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-dim">
              {info.quota.fiveHourPct !== undefined && (
                <span className="flex items-center gap-1.5">
                  <span>5h:</span>
                  <span className="h-1.5 w-16 overflow-hidden rounded-full bg-bg-4">
                    <span className={`block h-full rounded-full ${info.quota.fiveHourPct >= 40 ? 'bg-ok' : info.quota.fiveHourPct >= 15 ? 'bg-warn' : 'bg-bad'}`} style={{ width: `${Math.max(4, Math.min(100, info.quota.fiveHourPct))}%` }} />
                  </span>
                  <span className="font-mono">{info.quota.fiveHourPct}%</span>
                </span>
              )}
              {info.quota.weeklyPct !== undefined && (
                <span className="flex items-center gap-1.5">
                  <span>Semanal:</span>
                  <span className="h-1.5 w-16 overflow-hidden rounded-full bg-bg-4">
                    <span className={`block h-full rounded-full ${info.quota.weeklyPct >= 40 ? 'bg-ok' : info.quota.weeklyPct >= 15 ? 'bg-warn' : 'bg-bad'}`} style={{ width: `${Math.max(4, Math.min(100, info.quota.weeklyPct))}%` }} />
                  </span>
                  <span className="font-mono">{info.quota.weeklyPct}%</span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {info.state === 'nao_instalada' ? (
            <Button size="sm" variant="primary" icon="download" busy={busy === 'cli'} onClick={() => void step('cli', async () => {
              const r = await run(api().prepareCli(info.id));
              if (r.ok) toast.ok(r.data || 'CLI preparada.');
              return r;
            })}>Instalar CLI</Button>
          ) : (
            <Button size="sm" variant={connected ? undefined : 'primary'} busy={busy === 'login' || waitingLogin} onClick={() => void step('login', async () => {
              const r = await run(api().loginProvider(info.id));
              if (r.ok) {
                setWaitingLogin(true);
                toast.info(`Conclua o login de ${info.label} no navegador; o status atualizará sozinho.`);
              }
              return r;
            })}>
              {waitingLogin ? 'Aguardando login...' : connected ? 'Reconectar' : 'Conectar'}
            </Button>
          )}
          <Button size="sm" busy={busy === 'test'} onClick={() => void step('test', async () => {
            const r = await run(api().testProvider(info.id));
            setTestMsg(r.ok && r.data ? `${r.data.message} (${r.data.ms} ms)` : '');
            return r;
          })}>Testar</Button>
          {connected && (
            <Button size="sm" variant="danger" busy={busy === 'logout'} onClick={() => void step('logout', () => run(api().logoutProvider(info.id), 'Desconectado.'))}>
              Desconectar
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setAdvanced((v) => !v)}>
            {advanced ? 'Ocultar opções' : 'Avançado'}
          </Button>
        </div>
      </div>

      {testMsg && <p className="mt-2 text-xs text-ok">{testMsg}</p>}

      {advanced && (
        <div className="mt-4 border-t border-line pt-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Modelo padrão"><input className={inputCls} list={`cat-${info.id}`} value={prefs.model} placeholder="Padrão da CLI" onChange={(e) => setPrefs({ ...prefs, model: e.target.value })} /></Field>
            <datalist id={`cat-${info.id}`}>{editedModels.map((m) => <option key={m} value={m} />)}</datalist>
            <Field label="Esforço padrão" hint={caps.effort ? undefined : 'Não suportado por esta CLI.'}>
              <select className={inputCls} disabled={!caps.effort} value={prefs.effort} onChange={(e) => setPrefs({ ...prefs, effort: e.target.value as Effort | '' })}>
                <option value="">Padrão</option>
                {(caps.efforts.length ? caps.efforts : EFFORTS).map((e) => <option key={e} value={e}>{e}</option>)}
              </select>
            </Field>
            <Field label="Modo de sessão">
              <select className={inputCls} value={prefs.sessionMode} onChange={(e) => setPrefs({ ...prefs, sessionMode: e.target.value as ProviderPrefs['sessionMode'] })}>
                <option value="isolada">Isolada (cofre do app)</option>
                <option value="sistema">Sistema (login do PC)</option>
              </select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-xs text-ink-dim">
              <Toggle checked={prefs.allowPathFallback} onChange={(v) => setPrefs({ ...prefs, allowPathFallback: v })} label="Permitir CLI do PATH" /> Usar CLI instalada no PC
            </label>
          </div>

          <div className="mt-3">
            <Field label="Modelos sugeridos (um por linha)"><textarea className={`${inputCls} h-16 font-mono text-xs`} value={catalog} onChange={(e) => setCatalog(e.target.value)} /></Field>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={!dirty} busy={busy === 'save'} onClick={() => void step('save', () => run(api().saveProviderPrefs(info.id, { ...prefs, models: editedModels }), 'Preferências salvas.'))}>Salvar</Button>
            <Button size="sm" icon="download" busy={busy === 'cli'} onClick={() => void step('cli', async () => {
              const r = await run(api().prepareCli(info.id));
              if (r.ok) toast.ok(r.data || 'CLI preparada.');
              return r;
            })}>Atualizar CLI</Button>
          </div>

          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-3 text-[11px] text-ink-dim">
            <dt className="text-ink-faint">CLI</dt>
            <dd className="break-all font-mono">{info.cliPath || '—'} {info.version && `(${info.version})`}</dd>
            <dt className="text-ink-faint">Sessão</dt>
            <dd>{info.sessionPortability || '—'}</dd>
          </dl>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <Cap ok={caps.images} label="Imagens" />
            <Cap ok={caps.effort} label="Esforço" />
            <Cap ok={caps.structuredOutput} label="Saída estruturada" />
          </ul>
        </div>
      )}
    </article>
  );
}

export function ConnectionsScreen({ providers, onChanged }: { providers: ProviderInfo[]; onChanged: () => void }) {
  const anyConnected = providers.some((p) => p.state === 'conectado');
  return (
    <Page title="Conexões">
      {providers.length > 0 && !anyConnected && (
        <Notice tone="warn" className="mb-4">Conecte pelo menos uma IA abaixo para liberar o chat e as reuniões.</Notice>
      )}
      <p className="mb-4 text-sm text-ink-dim">Conecte suas contas oficiais para usar as IAs na sala.</p>
      <div className="space-y-3">{providers.map((p) => <ProviderCard key={p.id} info={p} onChanged={onChanged} />)}</div>
    </Page>
  );
}

// ---------------- Configurações ----------------
export function SettingsScreen({ settings, appState, onSaved }: { settings: AppSettings; appState: AppState; onSaved: () => void }) {
  const [name, setName] = useState(settings.ownerName);
  const [lock, setLock] = useState(String(settings.autoLockMinutes));
  const [limits, setLimits] = useState<MeetingLimits>(settings.defaultLimits);
  const [enter, setEnter] = useState(settings.sendOnEnter);
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    const minutes = Math.max(0, Math.round(Number(lock) || 0));
    setBusy(true);
    const r = await run(api().saveSettings({ ownerName: name.trim(), autoLockMinutes: minutes, defaultLimits: limits, sendOnEnter: enter }), 'Configurações salvas.');
    setBusy(false);
    if (r.ok) onSaved();
  };

  return (
    <Page title="Configurações">
      {appState.fallback && (
        <Notice tone="warn" className="mb-4">Modo portable em fallback (%APPDATA%\MesaDeIAs): a pasta do aplicativo não é gravável, então os dados ficam neste PC.</Notice>
      )}
      <div className="space-y-4 rounded-lg border border-line bg-bg-1 p-4">
        <Field label="Nome do proprietário"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Bloqueio automático por inatividade (minutos, 0 = desligado)" hint="O bloqueio é aplicado pelo aplicativo; ao bloquear, a senha é exigida novamente.">
          <input className={`${inputCls} max-w-[10rem]`} type="number" min={0} max={1440} value={lock} onChange={(e) => setLock(e.target.value)} />
        </Field>
        <div className="flex items-center gap-2 text-sm">
          <Toggle checked={enter} onChange={setEnter} label="Enter envia a mensagem" />
          <span>{enter ? 'Enter envia (Shift+Enter quebra linha)' : 'Ctrl+Enter envia (Enter quebra linha)'}</span>
        </div>
      </div>
      <SectionTitle>Limites padrão para novas reuniões</SectionTitle>
      <div className="rounded-lg border border-line bg-bg-1 p-4"><LimitsForm value={limits} onChange={setLimits} /></div>
      <div className="mt-4"><Button variant="primary" busy={busy} onClick={() => void save()}>Salvar configurações</Button></div>
      <p className="mt-6 text-[11px] text-ink-faint">Versão {appState.version} · Dados em <span className="font-mono">{appState.root}</span></p>
    </Page>
  );
}

// ---------------- Perfil ----------------
export function ProfileScreen({ ownerName, onLock, onSaved }: { ownerName: string; onLock: () => void; onSaved: () => void }) {
  const [current, setCurrent] = useState('');
  const [name, setName] = useState(ownerName);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => setName(ownerName), [ownerName]);

  const save = async (): Promise<void> => {
    if (!current) return setErr('Informe a senha atual.');
    if (pw && pw.length < 6) return setErr('A nova senha precisa ter ao menos 6 caracteres.');
    if (pw !== pw2) return setErr('A confirmação não confere com a nova senha.');
    const input: { currentPassword: string; name?: string; newPassword?: string } = { currentPassword: current };
    if (name.trim() && name.trim() !== ownerName) input.name = name.trim();
    if (pw) input.newPassword = pw;
    if (!input.name && !input.newPassword) return setErr('Nada para alterar.');
    setErr('');
    setBusy(true);
    try {
      const r = await api().updateProfile(input);
      if (r.ok) { toast.ok('Perfil atualizado.'); setCurrent(''); setPw(''); setPw2(''); onSaved(); } else setErr(r.error ?? 'Não foi possível atualizar.');
    } catch (e) { setErr(errMsg(e)); }
    setBusy(false);
  };

  return (
    <Page title="Perfil do proprietário">
      <div className="space-y-4 rounded-lg border border-line bg-bg-1 p-4">
        <Field label="Nome"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Nova senha (deixe em branco para manter)"><input className={inputCls} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Confirmar nova senha"><input className={inputCls} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Senha atual (obrigatória para alterar)"><input className={inputCls} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /></Field>
        {err && <p className="text-xs text-bad" role="alert">{err}</p>}
        <Button variant="primary" busy={busy} onClick={() => void save()}>Salvar alterações</Button>
      </div>
      <SectionTitle>Sessão</SectionTitle>
      <Button icon="lock" onClick={onLock}>Bloquear agora</Button>
      <p className="mt-2 text-xs text-ink-faint">Atalho: Ctrl+L. Recomendado ao usar o pendrive em computadores de terceiros.</p>
    </Page>
  );
}
