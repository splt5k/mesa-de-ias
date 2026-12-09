import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../lib/hooks';
import { cycleDurationMs, fmtDuration, fmtTime, meetingStateTone, outcomeTone, STAGE_NAMES } from '../lib/format';
import type { ChairEvent, MeetingDetail, MeetingEvent, ReportEvent, StageEvent } from '../lib/types';
import { Icon } from './Icon';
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

function ChairCard({ ev }: { ev: ChairEvent }) {
  return (
    <article className="rounded-lg border border-brand/50 bg-brand/5 px-3 py-2.5">
      <header className="mb-1.5 flex items-center gap-2">
        <Icon name="gavel" size={14} className="text-brand" />
        <span className="text-sm font-semibold text-brand">Presidente da Mesa</span>
        <Badge tone="brand">{ev.kind === 'pauta' ? 'Pauta' : 'Diretriz'}</Badge>
        <span className="ml-auto text-[11px] text-ink-faint">{fmtTime(ev.at)}</span>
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
        <div className="mt-3 rounded-md border border-line bg-bg-1 px-3 py-2">
          <p className="mb-1 text-[11px] text-ink-faint">Síntese narrativa gerada por {ev.narrative.by} — confira o quadro auditável</p>
          <Markdown text={ev.narrative.text} />
        </div>
      )}
      <Button size="sm" className="mt-3" onClick={onOpen}>Abrir quadro completo</Button>
    </article>
  );
}

function StageHeader({ ev }: { ev: StageEvent }) {
  return (
    <div className="flex items-center gap-3 pt-2" role="separator">
      <span className="h-px flex-1 bg-line" />
      <span className="text-center text-[11px] font-medium uppercase tracking-wide text-ink-faint">
        Ciclo {ev.cycle} · Etapa {ev.stage} — {STAGE_NAMES[ev.stage]}{ev.round > 0 ? ` · Rodada ${ev.round}` : ''}
        {ev.text && <span className="ml-2 font-normal normal-case tracking-normal">{ev.text}</span>}
      </span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function Room({ detail, onOpenSummary }: { detail: MeetingDetail; onOpenSummary: () => void }) {
  const { meeting, events, run } = detail;
  const [filters, setFilters] = useState<Filters>(NO_FILTER);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const now = useNow(run.running);

  const labels = useMemo(() => [...new Set(events.flatMap((e) => (e.type === 'turn' ? [e.label] : [])))], [events]);
  const shown = useMemo(() => events.filter((e) => isVisible(e, filters)), [events, filters]);
  const filtering = filters.stage !== 0 || filters.participant !== '' || filters.devil || filters.query !== '';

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
      <header className="border-b border-line bg-bg-1 px-4 py-2.5">
        <div className="mx-auto w-full max-w-[860px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 truncate text-base font-semibold">{meeting.name}</h1>
            <Badge tone={meetingStateTone(meeting.state)}>{meeting.state}</Badge>
            {(run.running || lastCycle > 0) && (
              <span className="text-xs text-ink-dim">
                Ciclo {cycle}{run.running && run.round > 0 ? ` · Rodada ${run.round}` : ''}{duration > 0 ? ` · ${fmtDuration(duration)}` : ''}
              </span>
            )}
          </div>
          {meeting.subject && <p className="mt-0.5 line-clamp-2 text-xs text-ink-dim">{meeting.subject}</p>}
          <div className="mt-2.5"><Timeline detail={detail} /></div>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <select className={`${inputCls} !w-auto !py-1 !text-xs`} value={filters.stage} onChange={(e) => set({ stage: Number(e.target.value) })} aria-label="Filtrar por etapa">
              <option value={0}>Todas as etapas</option>
              {[1, 2, 3, 4, 5, 6].map((s) => <option key={s} value={s}>{s}. {STAGE_NAMES[s]}</option>)}
            </select>
            <select className={`${inputCls} !w-auto !py-1 !text-xs`} value={filters.participant} onChange={(e) => set({ participant: e.target.value })} aria-label="Filtrar por participante">
              <option value="">Todos os participantes</option>
              {labels.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
            <label className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${filters.devil ? 'border-devil/50 text-devil' : 'border-line text-ink-dim'}`}>
              <input type="checkbox" checked={filters.devil} onChange={(e) => set({ devil: e.target.checked })} /> Só Advogado do Diabo
            </label>
            <div className="relative min-w-[8rem] flex-1">
              <Icon name="search" size={13} className="pointer-events-none absolute left-2 top-2 text-ink-faint" />
              <input className={`${inputCls} !py-1 !pl-7 !text-xs`} placeholder="Buscar no texto da reunião" value={filters.query} onChange={(e) => set({ query: e.target.value })} />
            </div>
            {filtering && <Button size="sm" variant="ghost" onClick={() => setFilters(NO_FILTER)}>Limpar filtros</Button>}
          </div>
        </div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-3">
          {shown.length === 0 && (
            <div className="py-16 text-center text-sm text-ink-faint">
              {filtering ? 'Nenhum item corresponde aos filtros.' : 'Escreva a pauta no campo abaixo e clique em “Iniciar debate”.'}
            </div>
          )}
          {shown.map((e) => {
            switch (e.type) {
              case 'turn': return <TurnCard key={e.id} turn={e} />;
              case 'chair': return <ChairCard key={e.id} ev={e} />;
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
