import { useMemo, useState } from 'react';
import { api, run } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { toast } from '../lib/toast';
import { PROVIDER_LABEL, type MeetingDetail, type ProviderId, type ReportEvent } from '../lib/types';
import { Markdown } from './Markdown';
import { ReportView } from './ReportView';
import { Button, Empty, Field, SectionTitle, inputCls } from './ui';

export function SummaryTab({ detail }: { detail: MeetingDetail }) {
  const { meeting, events } = detail;
  const report = useMemo<ReportEvent | null>(() => {
    let best: ReportEvent | null = null;
    for (const e of events) if (e.type === 'report' && (!best || e.cycle >= best.cycle)) best = e;
    return best;
  }, [events]);
  const [reporter, setReporter] = useState<ProviderId>((meeting.reporter || meeting.participants.find((p) => p.enabled)?.provider || 'claude') as ProviderId);
  const [busy, setBusy] = useState<string>('');

  if (!report) {
    return <Empty>O relatório aparece aqui ao final do primeiro ciclo de debate.</Empty>;
  }
  const cycle = report.cycle;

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
    await run(api().generateNarrative(meeting.id, cycle, reporter), 'Síntese narrativa gerada.');
    setBusy('');
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" icon="copy" busy={busy === 'copy'} onClick={() => void copyReport()}>Copiar relatório</Button>
        <Button size="sm" icon="download" busy={busy === 'md'} onClick={() => void exportAs('md')}>Exportar .md</Button>
        <Button size="sm" icon="download" busy={busy === 'json'} onClick={() => void exportAs('json')}>Exportar .json</Button>
      </div>
      <ReportView report={report.report} />

      <SectionTitle>Síntese narrativa</SectionTitle>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label="Relator">
            <select className={inputCls} value={reporter} onChange={(e) => setReporter(e.target.value as ProviderId)}>
              {(['claude', 'codex', 'gemini'] as const).map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
            </select>
          </Field>
        </div>
        <Button busy={busy === 'narr'} onClick={() => void narrate()}>Gerar síntese narrativa</Button>
      </div>
      {report.narrative && (
        <div className="mt-3 rounded-md border border-line bg-bg-2 px-3 py-2">
          <p className="mb-1.5 text-[11px] text-ink-faint">Síntese narrativa gerada por {report.narrative.by} — confira o quadro auditável</p>
          <Markdown text={report.narrative.text} />
        </div>
      )}
    </div>
  );
}
