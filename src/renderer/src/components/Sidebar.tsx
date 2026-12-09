import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, run } from '../lib/api';
import { toast } from '../lib/toast';
import { meetingStateTone, type Tone } from '../lib/format';
import type { MeetingState, MeetingSummary } from '../lib/types';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { ConfirmModal, Modal } from './Modal';
import { Button, Field, IconButton, inputCls } from './ui';

export type Route = 'main' | 'connections' | 'settings' | 'profile';
type Filter = 'todas' | 'fixadas' | 'arquivadas';

const DOT: Record<Tone, string> = {
  neutral: 'bg-ink-faint', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', devil: 'bg-devil', brand: 'bg-brand'
};

function StateDot({ state }: { state: MeetingState }) {
  return <span title={state} className={`h-2 w-2 shrink-0 rounded-full ${DOT[meetingStateTone(state)]} ${state === 'Em andamento' ? 'dot-live' : ''}`} />;
}

interface Props {
  meetings: MeetingSummary[];
  selectedId: string | null;
  route: Route;
  online: boolean;
  focusSearchSignal: number;
  newMeetingSignal: number;
  onSelect: (id: string) => void;
  onRoute: (r: Route) => void;
  onCreated: (id: string) => void;
  onDeleted: (id: string) => void;
  onLock: () => void;
  onChanged: () => void;
}

export function Sidebar(p: Props) {
  const [filter, setFilter] = useState<Filter>('todas');
  const [query, setQuery] = useState('');
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<MeetingSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const seen = useRef({ focus: p.focusSearchSignal, create: p.newMeetingSignal });
  useEffect(() => {
    if (p.focusSearchSignal !== seen.current.focus) { seen.current.focus = p.focusSearchSignal; searchRef.current?.focus(); }
  }, [p.focusSearchSignal]);
  useEffect(() => {
    if (p.newMeetingSignal !== seen.current.create) { seen.current.create = p.newMeetingSignal; setCreating(true); }
  }, [p.newMeetingSignal]);
  useEffect(() => {
    if (!menuId) return;
    const close = (): void => setMenuId(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menuId]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return p.meetings
      .filter((m) => (filter === 'arquivadas' ? m.archived : !m.archived && (filter === 'todas' || m.pinned)))
      .filter((m) => !q || m.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }, [p.meetings, filter, query]);

  const patch = async (id: string, body: { pinned?: boolean; archived?: boolean; name?: string }): Promise<void> => {
    try { await api().updateMeeting(id, body); p.onChanged(); } catch (e) { toast.error(errMsg(e)); }
  };

  const duplicate = async (m: MeetingSummary): Promise<void> => {
    try {
      const c = await api().createMeeting({ name: `${m.name} (cópia)`, subject: '', copyFrom: m.id });
      p.onCreated(c.id);
    } catch (e) { toast.error(errMsg(e)); }
  };

  const commitRename = async (): Promise<void> => {
    const id = renaming;
    setRenaming(null);
    if (id && renameText.trim()) await patch(id, { name: renameText.trim() });
  };

  const del = async (): Promise<void> => {
    if (!confirmDelete) return;
    const id = confirmDelete.id;
    const r = await run(api().deleteMeeting(id), 'Reunião excluída.');
    setConfirmDelete(null);
    if (r.ok) p.onDeleted(id);
  };

  const navBtn = (r: Route, icon: 'plug' | 'settings' | 'user', label: string) => (
    <button
      type="button" onClick={() => p.onRoute(r)}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${p.route === r ? 'bg-bg-4 text-ink' : 'text-ink-dim hover:bg-bg-3 hover:text-ink'}`}
    >
      <Icon name={icon} size={15} /> {label}
    </button>
  );

  return (
    <aside className="flex h-full w-full flex-col bg-bg-1" aria-label="Reuniões">
      <div className="flex items-center gap-2 px-3 pb-2 pt-3">
        <Logo size={24} />
        <span className="text-sm font-semibold tracking-tight">Mesa de IAs</span>
      </div>
      <div className="space-y-2 px-3">
        <Button variant="primary" icon="plus" className="w-full" onClick={() => setCreating(true)} title="Nova reunião (Ctrl+N)">
          Nova reunião <kbd className="ml-auto text-[10px] opacity-70">Ctrl+N</kbd>
        </Button>
        <div className="relative">
          <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-ink-faint" />
          <input
            ref={searchRef} className={`${inputCls} pl-8`} placeholder="Buscar reunião (Ctrl+K)" value={query}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); searchRef.current?.blur(); } }}
          />
        </div>
        <div className="flex gap-1">
          {(['todas', 'fixadas', 'arquivadas'] as const).map((f) => (
            <button
              key={f} type="button" onClick={() => setFilter(f)}
              className={`flex-1 rounded-md px-1.5 py-1 text-xs capitalize ${filter === f ? 'bg-bg-4 text-ink' : 'text-ink-dim hover:bg-bg-3'}`}
            >{f}</button>
          ))}
        </div>
      </div>

      <nav className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label="Lista de reuniões">
        {list.length === 0 && <p className="px-2 py-6 text-center text-xs text-ink-faint">Nenhuma reunião {filter === 'todas' ? '' : filter === 'fixadas' ? 'fixada' : 'arquivada'}.</p>}
        {list.map((m) => {
          const active = m.id === p.selectedId && p.route === 'main';
          return (
            <div key={m.id} className={`group relative flex items-center gap-2 rounded-md px-2 py-1.5 ${active ? 'bg-bg-3' : 'hover:bg-bg-2'}`}>
              <StateDot state={m.state} />
              {renaming === m.id ? (
                <input
                  className={`${inputCls} !py-0.5`} autoFocus value={renameText} onChange={(e) => setRenameText(e.target.value)}
                  onBlur={() => void commitRename()}
                  onKeyDown={(e) => { if (e.key === 'Enter') void commitRename(); if (e.key === 'Escape') setRenaming(null); }}
                />
              ) : (
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => p.onSelect(m.id)}>
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm">{m.name}</span>
                    {m.pinned && <Icon name="pin" size={11} className="shrink-0 text-ink-faint" />}
                  </div>
                  <div className="truncate text-[11px] text-ink-faint">{m.state}</div>
                </button>
              )}
              <div className="relative">
                <IconButton
                  icon="more" label="Ações da reunião" className="opacity-60 group-hover:opacity-100"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => setMenuId(menuId === m.id ? null : m.id)}
                />
                {menuId === m.id && (
                  <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-md border border-line bg-bg-2 py-1 text-sm shadow-xl shadow-black/50" onMouseDown={(e) => e.stopPropagation()}>
                    {([
                      ['edit', 'Renomear', () => { setRenaming(m.id); setRenameText(m.name); }],
                      ['pin', m.pinned ? 'Desafixar' : 'Fixar', () => void patch(m.id, { pinned: !m.pinned })],
                      ['copy', 'Duplicar configuração', () => void duplicate(m)],
                      ['archive', m.archived ? 'Desarquivar' : 'Arquivar', () => void patch(m.id, { archived: !m.archived })]
                    ] as const).map(([icon, label, fn]) => (
                      <button key={label} type="button" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-bg-4" onClick={() => { setMenuId(null); fn(); }}>
                        <Icon name={icon} size={14} className="text-ink-dim" /> {label}
                      </button>
                    ))}
                    <button type="button" className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-bad hover:bg-bg-4" onClick={() => { setMenuId(null); setConfirmDelete(m); }}>
                      <Icon name="trash" size={14} /> Excluir
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="space-y-0.5 border-t border-line px-2 py-2">
        {navBtn('connections', 'plug', 'Conexões')}
        {navBtn('settings', 'settings', 'Configurações')}
        {navBtn('profile', 'user', 'Perfil')}
        <button type="button" onClick={p.onLock} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-ink-dim hover:bg-bg-3 hover:text-ink" title="Ctrl+L">
          <Icon name="lock" size={15} /> Bloquear agora
        </button>
        <div className="flex items-center gap-2 px-2.5 pt-2 text-[11px] text-ink-faint" title={p.online ? 'Conectado à rede' : 'Sem rede: histórico disponível apenas para leitura'}>
          <span className={`h-1.5 w-1.5 rounded-full ${p.online ? 'bg-ok' : 'bg-warn'}`} />
          {p.online ? 'Online' : 'Offline — modo leitura'}
        </div>
      </div>

      {creating && <NewMeetingModal onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); p.onCreated(id); }} />}
      {confirmDelete && (
        <ConfirmModal title="Excluir reunião" confirmLabel="Excluir" danger onConfirm={() => void del()} onClose={() => setConfirmDelete(null)}>
          Excluir definitivamente <strong>{confirmDelete.name}</strong>, com histórico, contexto e log? Esta ação não pode ser desfeita.
        </ConfirmModal>
      )}
    </aside>
  );
}

function NewMeetingModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      const m = await api().createMeeting({ name: name.trim() || 'Nova reunião', subject: subject.trim() });
      onCreated(m.id);
    } catch (e) {
      toast.error(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Nova reunião" size="sm" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" busy={busy} onClick={() => void create()}>Criar reunião</Button></>}
    >
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Field label="Nome"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="Ex.: Arquitetura do módulo de relatórios" /></Field>
        <Field label="Assunto (opcional)"><textarea className={`${inputCls} h-20 resize-none`} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
