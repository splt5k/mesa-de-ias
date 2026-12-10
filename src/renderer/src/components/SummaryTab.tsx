import { useEffect, useMemo, useState } from 'react';
import { api, run } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { toast } from '../lib/toast';
import { PROVIDER_LABEL, type ChairEvent, type MeetingDetail, type ProviderId, type ReportEvent } from '../lib/types';
import { Markdown } from './Markdown';
import { ReportView } from './ReportView';
import { Button, Empty, SectionTitle, inputCls } from './ui';

export function SummaryTab({ detail }: { detail: MeetingDetail }) {
  const { meeting, events } = detail;

  // Último ReportEvent de cada ciclo (mais recente primeiro), junto com a pauta daquele ciclo.
  const cycles = useMemo(() => {
    const byCycle = new Map<number, ReportEvent>();
    const pautaByCycle = new Map<number, string>();
    for (const e of events) {
      if (e.type === 'chair' && e.kind === 'pauta' && !pautaByCycle.has(e.cycle)) pautaByCycle.set(e.cycle, e.text);
      if (e.type === 'report') byCycle.set(e.cycle, e);
    }
    return [...byCycle.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([cycle, ev]) => ({ cycle, ev, pauta: pautaByCycle.get(cycle) ?? '' }));
  }, [events]);

  const [selectedCycle, setSelectedCycle] = useState<number>(cycles[0]?.cycle ?? 0);
  useEffect(() => {
    if (!cycles.some((c) => c.cycle === selectedCycle)) {
      setSelectedCycle(cycles[0]?.cycle ?? 0);
    }
  }, [cycles, selectedCycle]);

  const current = cycles.find((c) => c.cycle === selectedCycle) ?? cycles[0] ?? null;
  const [reporter, setReporter] = useState<ProviderId>((meeting.reporter || meeting.participants.find((p) => p.enabled)?.provider || 'claude') as ProviderId);
  const [busy, setBusy] = useState<string>('');

  if (!current) {
    return <Empty>O veredito aparece aqui ao final do primeiro ciclo de debate.</Empty>;
  }
  const report = current.ev;
  const cycle = current.cycle;

  const copyReport = async (): Promise<void> => {
    setBusy('copy');
    try { await copyText(await api().reportMarkdown(meeting.id, cycle), 'Relatório copiado.'); } finally { setBusy(''); }
  };
  const exportAs = async (format: 'md' | 'json'): Promise<void> => {
    setBusy(format);
    const r = await run(api().exportReport(meeting.id, cycle, format));
    setBusy('');
    if (r.ok && r.data) toast.ok(`Exportado em ${r.data}`);
  };
  const narrate = async (): Promise<void> => {
    setBusy('narr');
    await run(api().generateNarrative(meeting.id, cycle, reporter), 'Veredito consolidado gerado.');
    setBusy('');
  };

  void (null as ChairEvent | null);

  return (
    <div className="space-y-3">
      {/* Seletor de ciclo/debate */}
      {cycles.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2.5" role="tablist" aria-label="Selecionar debate">
          {cycles.map((c) => {
            const active = c.cycle === cycle;
            const snippet = c.pauta ? c.pauta.replace(/\s+/g, ' ').slice(0, 34) + (c.pauta.length > 34 ? '…' : '') : '';
            return (
              <button
                key={c.cycle}
                type="button"
                role="tab"
                aria-selected={active}
                title={c.pauta || `Ciclo ${c.cycle}`}
                onClick={() => setSelectedCycle(c.cycle)}
                className={`max-w-full rounded-md border px-2 py-1 text-left text-[11px] transition-colors ${
                  active ? 'border-brand bg-brand/15 font-semibold text-ink' : 'border-line bg-bg-2 text-ink-dim hover:text-ink'
                }`}
              >
                <span>Debate #{c.cycle}</span>
                {snippet && <span className="ml-1.5 font-normal opacity-75">· {snippet}</span>}
              </button>
            );
          })}
        </div>
      )}

      {current.pauta && (
        <p className="line-clamp-2 rounded-md border border-line bg-bg-2 px-2.5 py-1.5 text-[11px] text-ink-dim" title={current.pauta}>
          <span className="font-semibold text-ink">Pauta:</span> {current.pauta}
        </p>
      )}

      {/* Veredito Final em destaque no topo */}
      <section className="rounded-lg border border-brand/50 bg-bg-2 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-brand">Veredito Final · Ciclo {cycle}</h3>
          <div className="flex items-center gap-1.5">
            <select
              className={`${inputCls} !w-auto !py-0.5 !text-[11px]`}
              value={reporter}
              onChange={(e) => setReporter(e.target.value as ProviderId)}
              aria-label="Relator do veredito"
            >
              {(['claude', 'codex', 'gemini'] as const).map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
            </select>
            <Button size="sm" busy={busy === 'narr'} onClick={() => void narrate()}>
              {report.narrative ? 'Regerar' : 'Gerar veredito'}
            </Button>
          </div>
        </div>
        {report.narrative ? (
          <div>
            <p className="mb-2 text-[10px] text-ink-faint">Consolidado por {report.narrative.by}</p>
            <Markdown text={report.narrative.text} />
          </div>
        ) : (
          <p className="text-xs text-ink-dim">
            Debate anterior sem veredito consolidado. Clique em <strong>Gerar veredito</strong> para condensar a direção prática deste ciclo.
          </p>
        )}
      </section>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon="copy" busy={busy === 'copy'} onClick={() => void copyReport()}>Copiar relatório</Button>
        <Button size="sm" icon="download" busy={busy === 'md'} onClick={() => void exportAs('md')}>Exportar .md</Button>
        <Button size="sm" icon="download" busy={busy === 'json'} onClick={() => void exportAs('json')}>Exportar .json</Button>
      </div>

      <SectionTitle>Detalhes auditáveis do Ciclo {cycle}</SectionTitle>
      <ReportView report={report.report} />
    </div>
  );
}
