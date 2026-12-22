import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, run as runApi } from '../lib/api';
import { toast } from '../lib/toast';
import { useNow } from '../lib/hooks';
import { cycleDurationMs, fmtDuration, fmtTime, meetingStateTone, outcomeTone, STAGE_NAMES } from '../lib/format';
import type {
  BranchInfo,
  ChairEvent,
  Checkpoint,
  CycleMode,
  MeetingDetail,
  MeetingEvent,
  ReportEvent,
  RollbackConflict,
  StageEvent,
  StreamChunkEvent,
  Turn
} from '../lib/types';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { Markdown } from './Markdown';
import { Modal } from './Modal';
import { TurnCard } from './TurnCard';
import { Badge, Button, inputCls } from './ui';

interface Filters { stage: number; participant: string; devil: boolean; query: string }
const NO_FILTER: Filters = { stage: 0, participant: '', devil: false, query: '' };

function isVisible(e: MeetingEvent, f: Filters): boolean {
  const q = f.query.trim().toLowerCase();
  switch (e.type) {
    case 'turn':
      if (f.stage && e.stage !== f.stage) return false;
      if (f.participant && e.label !== f.participant) return false;
      if (f.devil && e.role !== 'Advogado do Diabo') return false;
      return !q || e.raw.toLowerCase().includes(q) || JSON.stringify(e.structured ?? '').toLowerCase().includes(q);
    case 'stage':
      if (f.devil || f.participant || q) return false;
      return !f.stage || e.stage === f.stage;
    case 'chair':
      if (f.stage || f.participant || f.devil) return false;
      return !q || e.text.toLowerCase().includes(q);
    case 'report':
      if (f.participant || f.devil || q) return false;
      return !f.stage || f.stage === 6;
  }
}

function Timeline({ detail }: { detail: MeetingDetail }) {
  const { run, events } = detail;
  const current = run.running ? run.stage : 0;
  const lastCycle = events.reduce((m, e) => Math.max(m, e.cycle), 0);
  const reached = events
    .filter((e) => e.cycle === lastCycle)
    .reduce((m, e) => (e.type === 'turn' || e.type === 'stage' ? Math.max(m, e.stage) : e.type === 'report' ? 6 : m), 0);
  return (
    <ol className="flex items-center gap-1 overflow-hidden" aria-label="Etapas do ciclo">
      {[1, 2, 3, 4, 5, 6].map((s) => {
        const isCur = current === s;
        const done = current ? s < current : s <= reached;
        return (
          <li key={s} className="flex min-w-0 flex-1 items-center gap-1.5" title={`Etapa ${s} - ${STAGE_NAMES[s]}`} aria-current={isCur ? 'step' : undefined}>
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold ${isCur ? 'dot-live border-brand bg-brand/20 text-brand' : done ? 'border-ok/60 bg-ok/10 text-ok' : 'border-line text-ink-faint'}`}>
              {done && !isCur ? <Icon name="check" size={11} /> : s}
            </span>
            <span className={`hidden truncate text-[11px] lg:inline ${isCur ? 'font-medium text-ink' : 'text-ink-faint'}`}>{STAGE_NAMES[s]}</span>
            {s < 6 && <span className={`h-px min-w-1 flex-1 ${done ? 'bg-ok/40' : 'bg-line'}`} />}
          </li>
        );
      })}
    </ol>
  );
}

function getSiblingBranches(branches: BranchInfo[] | undefined, cp: Checkpoint | undefined): BranchInfo[] {
  if (!branches || branches.length < 2 || !cp) return [];
  const forked = branches.filter((b) => b.forkCheckpointId === cp.id);
  if (forked.length === 0) return [];
  const map = new Map<string, BranchInfo>();
  for (const f of forked) {
    if (f.parentBranchId) {
      const parent = branches.find((b) => b.id === f.parentBranchId);
      if (parent) map.set(parent.id, parent);
    }
    map.set(f.id, f);
  }
  const list = [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return list.length > 1 ? list : [];
}

function ChairCard({
  ev,
  canEdit,
  defaultMode,
  checkpoint,
  siblings,
  activeBranchId,
  hasReversibleFiles,
  editTrigger,
  onEdit,
  onSwitchBranch,
  onRewind
}: {
  ev: ChairEvent;
  canEdit: boolean;
  defaultMode: CycleMode;
  checkpoint?: Checkpoint;
  siblings: BranchInfo[];
  activeBranchId: string;
  hasReversibleFiles: boolean;
  editTrigger?: number;
  onEdit: (eventId: string, text: string, mode: CycleMode) => Promise<void>;
  onSwitchBranch: (branchId: string) => Promise<void>;
  onRewind: (checkpointId: string, revertFiles: boolean) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(ev.text);
  const [mode, setMode] = useState<CycleMode>(defaultMode);
  const [saving, setSaving] = useState(false);
  const [rewindOpen, setRewindOpen] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const openEdit = () => {
    setDraft(ev.text);
    setMode(defaultMode);
    setEditing(true);
    setTimeout(() => {
      const el = taRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 0);
  };

  useEffect(() => {
    if (editTrigger && editTrigger > 0 && canEdit && ev.kind === 'pauta') {
      openEdit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTrigger]);

  useEffect(() => {
    if (!rewindOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setRewindOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [rewindOpen]);

  const submit = async () => {
    const clean = draft.trim();
    if (!clean || saving) return;
    setSaving(true);
    await onEdit(ev.id, clean, mode);
    setSaving(false);
    setEditing(false);
  };

  const currentIdx = siblings.findIndex((b) => b.id === activeBranchId);
  const shownIdx = currentIdx >= 0 ? currentIdx : 0;
  const shownBranch = siblings[shownIdx];

  if (editing) {
    return (
      <article className="ml-auto w-full max-w-[85%] rounded-xl border border-brand/60 bg-bg-2 px-3.5 py-2.5 shadow-lg shadow-black/30">
        <header className="mb-1.5 flex items-center gap-2 text-[11px] text-ink-dim">
          <span className="font-semibold text-brand">Editando mensagem</span>
          <span className="text-ink-faint">· cria novo ramo a partir deste ponto</span>
        </header>
        <textarea
          ref={taRef}
          rows={Math.min(10, Math.max(2, draft.split('\n').length + 1))}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
            else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); }
          }}
          className={`${inputCls} !bg-bg-1 text-xs leading-relaxed`}
          placeholder="Edite seu prompt..."
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-line bg-bg-1 p-0.5 text-[11px]" role="group" aria-label="Modo de reenvio">
            <button
              type="button"
              onClick={() => setMode('rapido')}
              className={`rounded px-2 py-0.5 transition-colors ${mode === 'rapido' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
            >
              Rapido
            </button>
            <button
              type="button"
              onClick={() => setMode('duplo')}
              className={`rounded px-2 py-0.5 transition-colors ${mode === 'duplo' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
            >
              Duplo
            </button>
            <button
              type="button"
              onClick={() => setMode('debate')}
              className={`rounded px-2 py-0.5 transition-colors ${mode === 'debate' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
            >
              Mesa
            </button>
          </div>
          <span className="ml-auto text-[10px] text-ink-faint">Ctrl+Enter reenvia · Esc cancela</span>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(false)}>Cancelar</Button>
          <Button size="sm" variant="primary" disabled={saving || !draft.trim()} onClick={() => void submit()}>
            <Icon name="send" size={11} /> {saving ? 'Reenviando...' : 'Reenviar'}
          </Button>
        </div>
      </article>
    );
  }

  return (
    <article className="group ml-auto w-fit max-w-[85%] rounded-xl border border-brand/35 bg-brand/10 px-3.5 py-2.5">
      <header className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-ink-dim">
        <span className="font-semibold text-brand">{ev.kind === 'diretriz' ? 'Diretriz' : 'Você'}</span>
        {shownBranch?.archived && (
          <Badge tone="neutral">arquivado no ramo anterior</Badge>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-ink-faint">
          {siblings.length > 1 && (
            <span className="inline-flex items-center gap-0.5 rounded border border-line/70 bg-bg-1/80 px-1 py-0.5 text-[10px] text-ink-dim">
              <button
                type="button"
                disabled={shownIdx <= 0}
                onClick={() => void onSwitchBranch(siblings[shownIdx - 1].id)}
                className="rounded p-0.5 hover:bg-bg-3 hover:text-ink disabled:opacity-30"
                title="Ramo anterior"
                aria-label="Ramo anterior"
              >
                <Icon name="chevronLeft" size={11} />
              </button>
              <span className="px-0.5 tabular-nums">{shownIdx + 1}/{siblings.length}</span>
              <button
                type="button"
                disabled={shownIdx >= siblings.length - 1}
                onClick={() => void onSwitchBranch(siblings[shownIdx + 1].id)}
                className="rounded p-0.5 hover:bg-bg-3 hover:text-ink disabled:opacity-30"
                title="Próximo ramo"
                aria-label="Próximo ramo"
              >
                <Icon name="chevronRight" size={11} />
              </button>
            </span>
          )}

          {checkpoint && canEdit && (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setRewindOpen((v) => !v)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-ink-dim opacity-0 transition-opacity hover:bg-bg-3 hover:text-ink focus:opacity-100 group-hover:opacity-100"
                title="Voltar para este checkpoint"
              >
                <Icon name="rotateCcw" size={11} /> Voltar
              </button>
              {rewindOpen && (
                <div className="absolute right-0 top-full z-20 mt-1 w-60 rounded-lg border border-line bg-bg-1 p-1 shadow-xl shadow-black/50">
                  <button
                    type="button"
                    onClick={() => { setRewindOpen(false); void onRewind(checkpoint.id, false); }}
                    className="block w-full rounded px-2.5 py-1.5 text-left text-xs text-ink hover:bg-bg-3"
                  >
                    Reverter só a conversa
                  </button>
                  <button
                    type="button"
                    disabled={!hasReversibleFiles}
                    onClick={() => { setRewindOpen(false); void onRewind(checkpoint.id, true); }}
                    className="block w-full rounded px-2.5 py-1.5 text-left text-xs text-ink hover:bg-bg-3 disabled:cursor-not-allowed disabled:opacity-45"
                    title={hasReversibleFiles ? 'Reverte conversa e arquivos alterados com verificação SHA-256' : 'Nenhuma ação de arquivo reversível neste checkpoint'}
                  >
                    Reverter conversa + arquivos
                  </button>
                </div>
              )}
            </div>
          )}

          {canEdit && ev.kind === 'pauta' && (
            <button
              type="button"
              onClick={openEdit}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-ink-dim opacity-70 transition-opacity hover:bg-bg-3 hover:text-ink group-hover:opacity-100"
              title="Editar prompt criando novo ramo"
            >
              <Icon name="edit" size={11} /> Editar
            </button>
          )}
          <span>{fmtTime(ev.at)}</span>
        </span>
      </header>
      <Markdown text={ev.text} />
      {ev.attachments.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ev.attachments.map((a, i) => <Badge key={i}><Icon name="paperclip" size={10} />{a}</Badge>)}
        </div>
      )}
    </article>
  );
}

function ReportCard({ ev, onOpen }: { ev: ReportEvent; onOpen: () => void }) {
  const r = ev.report;
  const counts: [string, number, string][] = [
    ['consensos', r.consensos.length, 'text-ok'], ['parciais', r.consensosParciais.length, 'text-warn'],
    ['divergências', r.divergencias.length, 'text-bad'], ['riscos', r.riscos.length, 'text-warn'], ['falhas', r.falhas.length, 'text-bad']
  ];
  return (
    <article className="rounded-xl border border-line bg-bg-1/90 px-4 py-3">
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Relatório do ciclo {ev.cycle}</span>
        <Badge tone={outcomeTone(r.outcome)}>{r.outcome}</Badge>
        <span className="ml-auto text-[11px] text-ink-faint">{fmtTime(ev.at)}</span>
      </header>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {counts.map(([k, n, c]) => <span key={k} className="text-ink-dim"><span className={`font-semibold ${n ? c : ''}`}>{n}</span> {k}</span>)}
      </div>
      {r.alertas.length > 0 && <p className="mt-2 text-xs text-warn">{r.alertas[0]}{r.alertas.length > 1 && ` (+${r.alertas.length - 1})`}</p>}
      {ev.narrative && (
        <div className="turn-divider mt-3 pt-2.5">
          <p className="mb-1.5 text-[11px] font-semibold text-brand">Veredito Final · consolidado por {ev.narrative.by}</p>
          <Markdown text={ev.narrative.text} />
        </div>
      )}
      <Button size="sm" className="mt-3" onClick={onOpen}>Abrir quadro completo</Button>
    </article>
  );
}

function StageHeader({ ev }: { ev: StageEvent }) {
  const title = ev.text || `Etapa ${ev.stage} - ${STAGE_NAMES[ev.stage]}${ev.round > 0 ? ` · Rodada ${ev.round}` : ''}`;
  return (
    <div className="flex items-center gap-3 pt-1" role="separator">
      <span className="h-px flex-1 bg-line/60" />
      <span className="text-center text-[11px] font-medium text-ink-faint">{title}</span>
      <span className="h-px flex-1 bg-line/60" />
    </div>
  );
}

function ConflictModal({
  conflicts,
  onClose,
  onConfirm
}: {
  conflicts: RollbackConflict[];
  onClose: () => void;
  onConfirm: (selectedPaths: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const toggle = (path: string) => setSelected((s) => ({ ...s, [path]: !s[path] }));
  const chosen = Object.entries(selected).filter(([, v]) => v).map(([k]) => k);

  const REASON_LABEL: Record<RollbackConflict['reason'], string> = {
    diverged: 'Divergência externa',
    locked: 'Arquivo bloqueado',
    missing: 'Arquivo ausente',
    manual_only: 'Somente manual'
  };

  return (
    <Modal
      title="Conflitos ao reverter arquivos"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button
            variant="danger"
            disabled={chosen.length === 0 || busy}
            busy={busy}
            onClick={() => void (async () => {
              setBusy(true);
              await onConfirm(chosen);
              setBusy(false);
            })()}
          >
            Reverter selecionados ({chosen.length})
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-ink-dim">
        Alguns arquivos foram alterados fora do app ou não puderam ser revertidos automaticamente. Marque apenas os que deseja forçar a reversão.
      </p>
      <div className="space-y-3">
        {conflicts.map((c) => {
          const disabled = c.reason === 'manual_only' || c.reason === 'locked';
          return (
            <div key={`${c.actionId}:${c.path}`} className="border-t border-line/70 pt-3 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={Boolean(selected[c.path])}
                    onChange={() => toggle(c.path)}
                  />
                  <code className="font-mono">{c.path}</code>
                </label>
                <Badge tone={c.reason === 'manual_only' ? 'warn' : 'bad'}>{REASON_LABEL[c.reason]}</Badge>
              </div>
              {(c.baseContent !== undefined || c.expectedContent !== undefined || c.currentContent !== undefined) && (
                <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-3">
                  <div>
                    <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">Base</div>
                    <pre className="cmd-block max-h-36 overflow-auto rounded p-2 text-[11px] text-ink-dim">{c.baseContent ?? '(vazio)'}</pre>
                  </div>
                  <div>
                    <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">Esperado</div>
                    <pre className="cmd-block max-h-36 overflow-auto rounded p-2 text-[11px] text-ink-dim">{c.expectedContent ?? '(vazio)'}</pre>
                  </div>
                  <div>
                    <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">Atual</div>
                    <pre className="cmd-block max-h-36 overflow-auto rounded p-2 text-[11px] text-ink">{c.currentContent ?? '(vazio)'}</pre>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function WorkspaceMemoryModal({
  meetingId,
  initial,
  onClose,
  onSaved
}: {
  meetingId: string;
  initial: NonNullable<MeetingDetail['workspaceMemory']>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [stack, setStack] = useState(initial.stack.join('\n'));
  const [keyPaths, setKeyPaths] = useState(initial.keyPaths.join('\n'));
  const [servers, setServers] = useState(initial.servers.join('\n'));
  const [notes, setNotes] = useState(initial.notes.join('\n'));
  const [saving, setSaving] = useState(false);

  const toLines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

  const save = async () => {
    setSaving(true);
    const r = await runApi(
      api().saveWorkspaceMemory(meetingId, {
        stack: toLines(stack),
        keyPaths: toLines(keyPaths),
        servers: toLines(servers),
        notes: toLines(notes)
      }),
      'Memória curta do projeto salva.'
    );
    setSaving(false);
    if (r.ok) {
      onSaved();
      onClose();
    }
  };

  return (
    <Modal
      title="Memória curta do workspace"
      onClose={onClose}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" busy={saving} onClick={() => void save()}>Salvar</Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <p className="text-ink-dim">
          Resumo curto compartilhado entre turnos para o projeto <code className="font-mono text-ink">{initial.workspaceRoot}</code>. Um item por linha.
        </p>
        <label className="block">
          <span className="mb-1 block text-ink-dim">Stack</span>
          <textarea className={`${inputCls} min-h-[3.5rem] font-mono text-xs`} value={stack} onChange={(e) => setStack(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-ink-dim">Caminhos-chave</span>
          <textarea className={`${inputCls} min-h-[3.5rem] font-mono text-xs`} value={keyPaths} onChange={(e) => setKeyPaths(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-ink-dim">Servidores</span>
          <textarea className={`${inputCls} min-h-[3rem] font-mono text-xs`} value={servers} onChange={(e) => setServers(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-ink-dim">Notas</span>
          <textarea className={`${inputCls} min-h-[4rem] text-xs`} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

export function Room({
  detail,
  onOpenSummary,
  liveStreams,
  editLastSignal,
  onReload
}: {
  detail: MeetingDetail;
  onOpenSummary: () => void;
  liveStreams?: Record<string, StreamChunkEvent>;
  editLastSignal?: number;
  onReload?: () => void;
}) {
  const { meeting, events, run, checkpoints, branches, actions, workspaceMemory } = detail;
  const activeBranchId = detail.activeBranchId ?? meeting.activeBranchId ?? 'main';
  const [filters, setFilters] = useState<Filters>(NO_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [editingSubject, setEditingSubject] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState('');
  const [subjectExpanded, setSubjectExpanded] = useState(false);
  const [copiedSubject, setCopiedSubject] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [conflictState, setConflictState] = useState<{ checkpointId: string; conflicts: RollbackConflict[] } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const now = useNow(run.running);

  const labels = useMemo(() => [...new Set(events.flatMap((e) => (e.type === 'turn' ? [e.label] : [])))], [events]);
  const shown = useMemo(() => events.filter((e) => isVisible(e, filters)), [events, filters]);
  const filtering = filters.stage !== 0 || filters.participant !== '' || filters.devil || filters.query !== '';
  const hasDebate = useMemo(() => events.some((e) => e.type === 'stage' || e.type === 'report'), [events]);

  // Ultimo ChairEvent kind === 'pauta' para atalho Seta para cima
  const lastPautaId = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.type === 'chair' && e.kind === 'pauta') return e.id;
    }
    return null;
  }, [events]);

  // Streaming ao vivo (filtrando turnos que ja foram persistidos)
  const activeStreamTurns = useMemo(() => {
    if (!liveStreams) return [];
    const existingIds = new Set(events.filter((e) => e.type === 'turn').map((e) => e.id));
    return Object.values(liveStreams)
      .filter((s) => s.meetingId === meeting.id && !s.done && !existingIds.has(s.turnId))
      .map((s): Turn => ({
        id: s.turnId,
        type: 'turn',
        cycle: run.cycle || meeting.cycleCount || 1,
        round: run.round || 0,
        stage: (run.stage || 1) as Turn['stage'],
        kind: 'chat',
        provider: s.provider,
        model: '',
        label: s.label,
        role: 'Resposta',
        status: 'ok',
        error: '',
        raw: s.text,
        structured: null,
        parseWarning: '',
        startedAt: new Date().toISOString(),
        durationMs: 0,
        sentFiles: [],
        imageNotice: '',
        branchId: s.branchId
      }));
  }, [liveStreams, events, meeting.id, meeting.cycleCount, run.cycle, run.round, run.stage]);

  const lastCycle = events.reduce((m, e) => Math.max(m, e.cycle), 0);
  const cycle = run.running ? run.cycle : lastCycle || meeting.cycleCount;
  const duration = run.running && run.startedAt ? now - new Date(run.startedAt).getTime() : cycleDurationMs(events, lastCycle);

  const scrollToEnd = (smooth = false): void => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  const streamLen = activeStreamTurns.reduce((n, t) => n + t.raw.length, 0);
  const lastKey = `${shown.length ? shown[shown.length - 1].id : ''}:${shown.length}:${streamLen}`;
  useLayoutEffect(() => { if (stick.current) scrollToEnd(); }, [lastKey]);
  useEffect(() => { stick.current = true; setAtBottom(true); setEditingSubject(false); setSubjectExpanded(false); scrollToEnd(); }, [meeting.id]);

  const onScroll = (): void => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near;
    setAtBottom(near);
  };

  const set = (patch: Partial<Filters>): void => setFilters((f) => ({ ...f, ...patch }));

  const handleRewind = async (checkpointId: string, revertFiles: boolean, selectedPaths?: string[]): Promise<void> => {
    const r = await runApi(api().rewindCheckpoint(meeting.id, checkpointId, { revertFiles, selectedPaths }));
    if (!r.ok) return;
    const conflicts = r.data?.rollback?.conflicts ?? [];
    if (conflicts.length > 0 && !selectedPaths) {
      setConflictState({ checkpointId, conflicts });
    } else if (conflicts.length === 0 && revertFiles) {
      toast.ok('Conversa e arquivos revertidos.');
    } else if (!revertFiles) {
      toast.ok('Conversa revertida para este ponto.');
    }
    setConflictState(null);
    onReload?.();
  };

  const memoryCount = workspaceMemory
    ? workspaceMemory.stack.length + workspaceMemory.keyPaths.length + workspaceMemory.servers.length + workspaceMemory.notes.length
    : 0;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="border-b border-line/70 bg-bg-1/60 px-4 py-1.5">
        <div className="mx-auto w-full max-w-[860px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h1 className="min-w-0 truncate text-xs font-semibold text-ink">{meeting.name}</h1>
            <Badge tone={meetingStateTone(meeting.state)}>{meeting.state}</Badge>
            {(run.running || (hasDebate && lastCycle > 0)) && (
              <span className="text-[11px] text-ink-dim">
                {hasDebate ? `Ciclo ${cycle}` : ''}{run.running && run.round > 0 ? ` · Rodada ${run.round}` : ''}{duration > 0 ? `${hasDebate ? ' · ' : ''}${fmtDuration(duration)}` : ''}
              </span>
            )}
            {workspaceMemory && (
              <button
                type="button"
                onClick={() => setMemoryOpen(true)}
                className="inline-flex items-center gap-1 rounded border border-line/70 bg-bg-2 px-1.5 py-px text-[11px] text-ink-dim hover:border-brand/50 hover:text-ink"
                title="Editar memória curta do workspace"
              >
                <Icon name="book" size={10} />
                Memória ({memoryCount})
              </button>
            )}
            <span className="ml-auto flex items-center gap-1">
              {events.length > 0 && (
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void (async () => {
                    setExporting(true);
                    await runApi(api().exportPdf(meeting.id), 'PDF exportado com sucesso!');
                    setExporting(false);
                  })()}
                  className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-ink-dim hover:bg-bg-3 hover:text-ink disabled:opacity-50"
                  title="Exportar toda a conversa em PDF formatado"
                >
                  <Icon name="download" size={12} /> {exporting ? 'Gerando...' : 'PDF'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${showFilters || filtering ? 'bg-bg-3 text-ink' : 'text-ink-dim hover:text-ink'}`}
              >
                <Icon name="search" size={12} /> {filtering ? 'Filtros ativos' : 'Filtrar'}
              </button>
            </span>
          </div>

          {editingSubject ? (
            <div className="mt-1.5 flex flex-col gap-1.5">
              <textarea
                className={`${inputCls} min-h-[3.5rem] resize-y text-xs`}
                value={subjectDraft}
                onChange={(e) => setSubjectDraft(e.target.value)}
                placeholder="Descreva o assunto ou objetivo desta conversa..."
                autoFocus
              />
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void (async () => {
                    try {
                      await api().updateMeeting(meeting.id, { subject: subjectDraft.trim() });
                      toast.ok('Assunto atualizado.');
                      setEditingSubject(false);
                    } catch (e) { toast.error(errMsg(e)); }
                  })()}
                >
                  Salvar assunto
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditingSubject(false)}>Cancelar</Button>
              </div>
            </div>
          ) : meeting.subject ? (
            <div className="mt-1 flex items-start gap-1.5">
              <p
                onClick={() => setSubjectExpanded((v) => !v)}
                className={`min-w-0 flex-1 select-text cursor-pointer text-[11px] text-ink-dim ${subjectExpanded ? 'whitespace-pre-wrap' : 'line-clamp-1'}`}
                title={subjectExpanded ? 'Clique para recolher' : 'Clique para expandir'}
              >
                {meeting.subject}
              </p>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(meeting.subject);
                  setCopiedSubject(true);
                  setTimeout(() => setCopiedSubject(false), 1500);
                }}
                className="shrink-0 rounded p-0.5 text-ink-faint hover:bg-bg-3 hover:text-ink"
                title="Copiar assunto"
                aria-label="Copiar assunto"
              >
                <Icon name={copiedSubject ? 'check' : 'copy'} size={11} />
              </button>
              <button
                type="button"
                onClick={() => { setSubjectDraft(meeting.subject); setEditingSubject(true); }}
                className="shrink-0 rounded p-0.5 text-ink-faint hover:bg-bg-3 hover:text-ink"
                title="Editar assunto"
                aria-label="Editar assunto"
              >
                <Icon name="edit" size={11} />
              </button>
            </div>
          ) : null}

          {hasDebate && <div className="mt-1.5"><Timeline detail={detail} /></div>}

          {(showFilters || filtering) && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {hasDebate && (
                <select className={`${inputCls} !w-auto !py-1 !text-xs`} value={filters.stage} onChange={(e) => set({ stage: Number(e.target.value) })} aria-label="Filtrar por etapa">
                  <option value={0}>Todas as etapas</option>
                  {[1, 2, 3, 4, 5, 6].map((s) => <option key={s} value={s}>{s}. {STAGE_NAMES[s]}</option>)}
                </select>
              )}
              <select className={`${inputCls} !w-auto !py-1 !text-xs`} value={filters.participant} onChange={(e) => set({ participant: e.target.value })} aria-label="Filtrar por participante">
                <option value="">Todas as IAs</option>
                {labels.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              {hasDebate && (
                <label className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${filters.devil ? 'border-devil/50 text-devil' : 'border-line text-ink-dim'}`}>
                  <input type="checkbox" checked={filters.devil} onChange={(e) => set({ devil: e.target.checked })} /> Só Advogado do Diabo
                </label>
              )}
              <div className="relative min-w-[8rem] flex-1">
                <Icon name="search" size={13} className="pointer-events-none absolute left-2 top-2 text-ink-faint" />
                <input
                  data-search="true"
                  className={`${inputCls} !py-1 !pl-7 !text-xs`}
                  placeholder="Buscar na conversa"
                  value={filters.query}
                  onChange={(e) => set({ query: e.target.value })}
                />
              </div>
              {filtering && <Button size="sm" variant="ghost" onClick={() => setFilters(NO_FILTER)}>Limpar</Button>}
            </div>
          )}
        </div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-3">
          {shown.length === 0 && activeStreamTurns.length === 0 && (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <div className="mb-3 rounded-2xl border border-line bg-bg-1 p-3"><Logo size={32} /></div>
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {filtering ? 'Nenhuma mensagem encontrada' : 'O que vamos analisar?'}
              </h2>
              <p className="mt-1.5 max-w-sm text-xs text-ink-dim">
                {filtering ? 'Ajuste os filtros acima para ver outras mensagens.' : 'Vincule um projeto ou envie sua mensagem nos modos Rapido, Duplo ou Mesa.'}
              </p>
            </div>
          )}
          {shown.map((e) => {
            switch (e.type) {
              case 'turn':
                return (
                  <TurnCard
                    key={e.id}
                    turn={e}
                    onExpandContext={(turnId) => void runApi(api().expandContextTurn(meeting.id, turnId))}
                    onEscalateMesa={(turnId) => void runApi(api().escalateToMesa(meeting.id, turnId))}
                    onToggleContextInclude={(turnId, included) => void runApi(api().setTurnContextIncluded(meeting.id, turnId, included))}
                  />
                );
              case 'chair': {
                const cycleWasDebate = events.some((x) => x.cycle === e.cycle && (x.type === 'stage' || x.type === 'report'));
                const cp = checkpoints?.find((c) => c.eventId === e.id || c.id === e.checkpointId);
                const siblings = getSiblingBranches(branches, cp);
                const hasReversibleFiles = Boolean(
                  cp && actions.some((a) => a.checkpointId === cp.id && a.status === 'executada' && a.reversible !== false)
                );
                return (
                  <ChairCard
                    key={e.id}
                    ev={e}
                    canEdit={!run.running}
                    defaultMode={cycleWasDebate ? 'debate' : 'rapido'}
                    checkpoint={cp}
                    siblings={siblings}
                    activeBranchId={activeBranchId}
                    hasReversibleFiles={hasReversibleFiles}
                    editTrigger={e.id === lastPautaId ? editLastSignal : undefined}
                    onEdit={async (eventId, text, mode) => {
                      await runApi(api().editPrompt(meeting.id, eventId, text, mode));
                    }}
                    onSwitchBranch={async (branchId) => {
                      const r = await runApi(api().switchBranch(meeting.id, branchId));
                      if (r.ok) onReload?.();
                    }}
                    onRewind={async (cpId, revertFiles) => {
                      await handleRewind(cpId, revertFiles);
                    }}
                  />
                );
              }
              case 'stage': return <StageHeader key={e.id} ev={e} />;
              case 'report': return <ReportCard key={e.id} ev={e} onOpen={onOpenSummary} />;
            }
          })}

          {/* Streaming progressivo ao vivo */}
          {activeStreamTurns.map((t) => (
            <TurnCard
              key={`stream:${t.id}`}
              turn={t}
              streaming
              onStop={() => void runApi(api().stop(meeting.id))}
            />
          ))}
        </div>
      </div>

      {!atBottom && (
        <button
          type="button"
          onClick={() => { stick.current = true; scrollToEnd(true); setAtBottom(true); }}
          className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-bg-2 px-3 py-1.5 text-xs text-ink shadow-lg shadow-black/40 hover:bg-bg-3"
        >
          <Icon name="arrowDown" size={13} /> Ir para o final
        </button>
      )}

      {memoryOpen && workspaceMemory && (
        <WorkspaceMemoryModal
          meetingId={meeting.id}
          initial={workspaceMemory}
          onClose={() => setMemoryOpen(false)}
          onSaved={() => onReload?.()}
        />
      )}

      {conflictState && (
        <ConflictModal
          conflicts={conflictState.conflicts}
          onClose={() => setConflictState(null)}
          onConfirm={(selectedPaths) => handleRewind(conflictState.checkpointId, true, selectedPaths)}
        />
      )}
    </div>
  );
}
