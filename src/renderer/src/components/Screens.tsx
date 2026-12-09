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
  const [busy, setBusy] = useState('');
  const [testMsg, setTestMsg] = useState('');

  useEffect(() => { setPrefs(info.prefs); setCatalog(info.prefs.models.join('\n')); }, [info.prefs]);

  const step = async (name: string, fn: () => Promise<{ ok: boolean }>): Promise<void> => {
    setBusy(name);
    await fn();
    setBusy('');
    onChanged();
  };

  const editedModels = catalog.split('\n').map((m) => m.trim()).filter(Boolean);
  const dirty = JSON.stringify({ ...prefs, models: editedModels }) !== JSON.stringify(info.prefs);
  const caps = info.capabilities;

  return (
    <article className="rounded-lg border border-line bg-bg-1 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <ProviderBadge provider={info.id} />
        <h2 className="text-sm font-semibold">{info.label}</h2>
        <Badge tone={CONNECTION_TONE[info.state]}>{CONNECTION_LABEL[info.state]}</Badge>
        <Badge tone={caps.validated ? 'ok' : 'warn'}>{caps.validated ? 'validado' : 'não validado'}</Badge>
      </header>
      {info.detail && <p className="mt-2 text-xs text-ink-dim">{info.detail}</p>}

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-ink-faint">Conta</dt><dd>{info.account || '—'}</dd>
        <dt className="text-ink-faint">CLI</dt>
        <dd className="break-all font-mono">{info.cliPath || '—'} {info.version && <span className="text-ink-dim">({info.version})</span>}</dd>
        <dt className="text-ink-faint">Origem</dt>
        <dd>{info.cliSource === 'runtime' ? 'Embarcada (runtime)' : info.cliSource === 'path' ? 'PATH do sistema' : 'Nenhuma'}</dd>
        <dt className="text-ink-faint">Portabilidade</dt><dd className="text-ink-dim">{info.sessionPortability || '—'}</dd>
      </dl>

      <ul className="mt-3 space-y-1">
        <Cap ok={caps.images} label="Imagens" />
        <Cap ok={caps.effort} label="Esforço de raciocínio" />
        <Cap ok={caps.structuredOutput} label="Saída estruturada" />
      </ul>
      {caps.notes.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[11px] text-ink-faint">{caps.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}

      <SectionTitle>Preferências</SectionTitle>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Modelo padrão"><input className={inputCls} list={`cat-${info.id}`} value={prefs.model} placeholder="Padrão da CLI" onChange={(e) => setPrefs({ ...prefs, model: e.target.value })} /></Field>
        <datalist id={`cat-${info.id}`}>{editedModels.map((m) => <option key={m} value={m} />)}</datalist>
        <Field label="Esforço padrão" hint={caps.effort ? undefined : 'Esta CLI não suporta esforço.'}>
          <select className={inputCls} disabled={!caps.effort} value={prefs.effort} onChange={(e) => setPrefs({ ...prefs, effort: e.target.value as Effort | '' })}>
            <option value="">Padrão</option>
            {(caps.efforts.length ? caps.efforts : EFFORTS).map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
        </Field>
        <Field label="Modo de sessão">
          <select className={inputCls} value={prefs.sessionMode} onChange={(e) => setPrefs({ ...prefs, sessionMode: e.target.value as ProviderPrefs['sessionMode'] })}>
            <option value="isolada">Isolada (dados do aplicativo)</option>
            <option value="sistema">Sistema (login do PC)</option>
          </select>
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-xs text-ink-dim">
          <Toggle checked={prefs.allowPathFallback} onChange={(v) => setPrefs({ ...prefs, allowPathFallback: v })} label="Permitir CLI do PATH" /> Usar CLI do PATH se não houver embarcada
        </label>
      </div>
      {prefs.sessionMode === 'sistema'
        ? <Notice tone="warn" className="mt-2">Sessão do sistema: reutiliza o login existente neste PC e pode deixar rastros fora da pasta portátil. Evite em computadores de terceiros.</Notice>
        : <Notice tone="neutral" className="mt-2">Sessão isolada: o login fica no cofre do aplicativo, sem alterar o login do PC.</Notice>}
      <div className="mt-3">
        <Field label="Catálogo de modelos (um por linha)"><textarea className={`${inputCls} h-20 font-mono text-xs`} value={catalog} onChange={(e) => setCatalog(e.target.value)} /></Field>
      </div>
      <div className="mt-2">
        <Button size="sm" variant="primary" disabled={!dirty} busy={busy === 'save'} onClick={() => void step('save', () => run(api().saveProviderPrefs(info.id, { ...prefs, models: editedModels }), 'Preferências salvas.'))}>Salvar preferências</Button>
      </div>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
        <Button size="sm" busy={busy === 'test'} onClick={() => void step('test', async () => {
          const r = await run(api().testProvider(info.id));
          setTestMsg(r.ok && r.data ? `${r.data.message} (${r.data.ms} ms)` : '');
          return r;
        })}>Testar conexão</Button>
        <Button size="sm" variant="primary" busy={busy === 'login'} onClick={() => void step('login', () => run(api().loginProvider(info.id)))}>{info.state === 'conectado' ? 'Reconectar' : 'Conectar'}</Button>
        <Button size="sm" variant="danger" disabled={info.state === 'desconectado' || info.state === 'nao_instalada'} busy={busy === 'logout'} onClick={() => void step('logout', () => run(api().logoutProvider(info.id), 'Desconectado.'))}>Desconectar</Button>
        <Button size="sm" icon="download" busy={busy === 'cli'} onClick={() => void step('cli', async () => {
          const r = await run(api().prepareCli(info.id));
          if (r.ok) toast.ok(r.data || 'CLI preparada.');
          return r;
        })}>Baixar / atualizar CLI</Button>
      </div>
      {testMsg && <p className="mt-2 text-xs text-ok">{testMsg}</p>}
    </article>
  );
}

export function ConnectionsScreen({ providers, onChanged }: { providers: ProviderInfo[]; onChanged: () => void }) {
  return (
    <Page title="Conexões">
      <p className="mb-4 text-sm text-ink-dim">Cada IA usa a CLI oficial do provedor. O estado abaixo é verificado de verdade; recursos não suportados são mostrados explicitamente.</p>
      <div className="space-y-4">{providers.map((p) => <ProviderCard key={p.id} info={p} onChanged={onChanged} />)}</div>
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
