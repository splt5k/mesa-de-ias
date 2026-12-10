import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, run as runApi } from '../lib/api';
import { useNow } from '../lib/hooks';
import { cycleDurationMs, fmtDuration, fmtTime, meetingStateTone, outcomeTone, STAGE_NAMES } from '../lib/format';
import type { ChairEvent, CycleMode, MeetingDetail, MeetingEvent, ReportEvent, StageEvent } from '../lib/types';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { Markdown } from './Markdown';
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
  const reached = events.filter((e) => e.cycle === lastCycle).reduce((m, e) => (e.type === 'turn' || e.type === 'stage' ? Math.max(m, e.stage) : e.type === 'report' ? 6 : m), 0);
  return (
    <ol className="flex items-center gap-1 overflow-hidden" aria-label="Etapas do ciclo">
      {[1, 2, 3, 4, 5, 6].map((s) => {
        const isCur = current === s;
        const done = current ? s < current : s <= reached;
        return (
          <li key={s} className="flex min-w-0 flex-1 items-center gap-1.5" title={`Etapa ${s} — ${STAGE_NAMES[s]}`} aria-current={isCur ? 'step' : undefined}>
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

function ChairCard({
  ev, canEdit, defaultMode, onEdit
}: {
  ev: ChairEvent;
  canEdit: boolean;
  defaultMode: CycleMode;
  onEdit: (eventId: string, text: string, mode: CycleMode) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(ev.text);
  const [mode, setMode] = useState<CycleMode>(defaultMode);
  const [saving, setSaving] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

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

  const submit = async () => {
    const clean = draft.trim();
    if (!clean || saving) return;
    setSaving(true);
    await onEdit(ev.id, clean, mode);
    setSaving(false);
    setEditing(false);
  };

  if (editing) {
    return (
      <article className="ml-auto w-full max-w-[85%] rounded-xl border border-brand/60 bg-bg-2 px-3.5 py-2.5 shadow-lg shadow-black/30">
        <header className="mb-1.5 flex items-center gap-2 text-[11px] text-ink-dim">
          <span className="font-semibold text-brand">Editando mensagem</span>
          <span className="text-ink-faint">· volta a conversa para este ponto e reenvia</span>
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
              Conversa
            </button>
            <button
              type="button"
              onClick={() => setMode('debate')}
              className={`rounded px-2 py-0.5 transition-colors ${mode === 'debate' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
            >
              Debate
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
    <article className="group ml-auto w-fit max-w-[85%] rounded-xl border border-brand/40 bg-brand/10 px-3.5 py-2.5">
      <header className="mb-1 flex items-center gap-2 text-[11px] text-ink-dim">
        <span className="font-semibold text-brand">{ev.kind === 'diretriz' ? 'Diretriz' : 'Você'}</span>
        <span className="ml-auto flex items-center gap-1.5 text-ink-faint">
          {canEdit && ev.kind === 'pauta' && (
            <button
              type="button"
              onClick={openEdit}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-ink-dim opacity-70 transition-opacity hover:bg-bg-3 hover:text-ink group-hover:opacity-100"
              title="Editar prompt, voltar a conversa para este ponto e reenviar"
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
    <article className="rounded-lg border border-line bg-bg-2 px-3 py-3">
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
        <div className="mt-3 rounded-md border border-brand/40 bg-bg-1 px-3 py-2.5">
          <p className="mb-1.5 text-[11px] font-semibold text-brand">Veredito Final · consolidado por {ev.narrative.by}</p>
          <Markdown text={ev.narrative.text} />
        </div>
      )}
      <Button size="sm" className="mt-3" onClick={onOpen}>Abrir quadro completo</Button>
    </article>
  );
}

function StageHeader({ ev }: { ev: StageEvent }) {
  const title = ev.text || `Etapa ${ev.stage} — ${STAGE_NAMES[ev.stage]}${ev.round > 0 ? ` · Rodada ${ev.round}` : ''}`;
  return (
    <div className="flex items-center gap-3 pt-1" role="separator">
      <span className="h-px flex-1 bg-line/70" />
      <span className="text-center text-[11px] font-medium text-ink-faint">{title}</span>
      <span className="h-px flex-1 bg-line/70" />
    </div>
  );
}

export function Room({ detail, onOpenSummary }: { detail: MeetingDetail; onOpenSummary: () => void }) {
  const { meeting, events, run } = detail;
  const [filters, setFilters] = useState<Filters>(NO_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const now = useNow(run.running);

  const labels = useMemo(() => [...new Set(events.flatMap((e) => (e.type === 'turn' ? [e.label] : [])))], [events]);
  const shown = useMemo(() => events.filter((e) => isVisible(e, filters)), [events, filters]);
  const filtering = filters.stage !== 0 || filters.participant !== '' || filters.devil || filters.query !== '';
  const hasDebate = useMemo(() => events.some((e) => e.type === 'stage' || e.type === 'report'), [events]);

  const lastCycle = events.reduce((m, e) => Math.max(m, e.cycle), 0);
  const cycle = run.running ? run.cycle : lastCycle || meeting.cycleCount;
  const duration = run.running && run.startedAt ? now - new Date(run.startedAt).getTime() : cycleDurationMs(events, lastCycle);

  const scrollToEnd = (smooth = false): void => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  const lastKey = shown.length ? `${shown[shown.length - 1].id}:${shown.length}` : '';
  useLayoutEffect(() => { if (stick.current) scrollToEnd(); }, [lastKey]);
  useEffect(() => { stick.current = true; setAtBottom(true); scrollToEnd(); }, [meeting.id]);

  const onScroll = (): void => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near;
    setAtBottom(near);
  };

  const set = (patch: Partial<Filters>): void => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="border-b border-line bg-bg-1 px-4 py-2">
        <div className="mx-auto w-full max-w-[860px]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="min-w-0 truncate text-sm font-semibold">{meeting.name}</h1>
            <Badge tone={meetingStateTone(meeting.state)}>{meeting.state}</Badge>
            {(run.running || (hasDebate && lastCycle > 0)) && (
              <span className="text-xs text-ink-dim">
                {hasDebate ? `Ciclo ${cycle}` : ''}{run.running && run.round > 0 ? ` · Rodada ${run.round}` : ''}{duration > 0 ? `${hasDebate ? ' · ' : ''}${fmtDuration(duration)}` : ''}
              </span>
            )}
            <span className="ml-auto flex items-center gap-1.5">
              {events.length > 0 && (
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void (async () => {
                    setExporting(true);
                    await runApi(api().exportPdf(meeting.id), 'PDF exportado com sucesso!');
                    setExporting(false);
                  })()}
                  className="flex items-center gap-1 rounded px-2 py-0.5 text-xs text-ink-dim hover:bg-bg-3 hover:text-ink disabled:opacity-50"
                  title="Exportar toda a conversa em PDF formatado"
                >
                  <Icon name="download" size={12} /> {exporting ? 'Gerando PDF...' : 'Exportar PDF'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`flex items-center gap-1 rounded px-2 py-0.5 text-xs ${showFilters || filtering ? 'bg-bg-3 text-ink' : 'text-ink-dim hover:text-ink'}`}
              >
                <Icon name="search" size={12} /> {filtering ? 'Filtros ativos' : 'Filtrar'}
              </button>
            </span>
          </div>
          {meeting.subject && <p className="mt-0.5 line-clamp-1 text-xs text-ink-dim">{meeting.subject}</p>}
          {hasDebate && <div className="mt-2"><Timeline detail={detail} /></div>}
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
                <input className={`${inputCls} !py-1 !pl-7 !text-xs`} placeholder="Buscar na conversa" value={filters.query} onChange={(e) => set({ query: e.target.value })} />
              </div>
              {filtering && <Button size="sm" variant="ghost" onClick={() => setFilters(NO_FILTER)}>Limpar</Button>}
            </div>
          )}
        </div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-3">
          {shown.length === 0 && (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <div className="mb-3 rounded-2xl border border-line bg-bg-1 p-3"><Logo size={32} /></div>
              <h2 className="text-xl font-semibold tracking-tight text-ink">
                {filtering ? 'Nenhuma mensagem encontrada' : 'O que vamos analisar?'}
              </h2>
              <p className="mt-1.5 max-w-sm text-xs text-ink-dim">
                {filtering ? 'Ajuste os filtros acima para ver outras mensagens.' : 'Escolha um projeto abaixo ou envie sua mensagem no modo Conversa ou Debate.'}
              </p>
            </div>
          )}
          {shown.map((e) => {
            switch (e.type) {
              case 'turn': return <TurnCard key={e.id} turn={e} />;
              case 'chair': {
                const cycleWasDebate = events.some((x) => x.cycle === e.cycle && (x.type === 'stage' || x.type === 'report'));
                return (
                  <ChairCard
                    key={e.id}
                    ev={e}
                    canEdit={!run.running}
                    defaultMode={cycleWasDebate ? 'debate' : 'rapido'}
                    onEdit={async (eventId, text, mode) => {
                      await runApi(api().editPrompt(meeting.id, eventId, text, mode));
                    }}
                  />
                );
              }
              case 'stage': return <StageHeader key={e.id} ev={e} />;
              case 'report': return <ReportCard key={e.id} ev={e} onOpen={onOpenSummary} />;
            }
          })}
        </div>
      </div>

      {!atBottom && (
        <button
          type="button" onClick={() => { stick.current = true; scrollToEnd(true); setAtBottom(true); }}
          className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-bg-3 px-3 py-1.5 text-xs text-ink shadow-lg shadow-black/40 hover:bg-bg-4"
        >
          <Icon name="arrowDown" size={13} /> Ir para o final
        </button>
      )}
    </div>
  );
}
