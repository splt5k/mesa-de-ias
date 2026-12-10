import type { ReactNode } from 'react';
import { outcomeTone, type Tone } from '../lib/format';
import type { AuditReport } from '../lib/types';
import { Badge, TONE_BORDER, TONE_TEXT } from './ui';

function Block({
  title, tone, count, defaultOpen, children
}: {
  title: string;
  tone: Tone;
  count: number;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  if (count === 0) return null;
  const open = defaultOpen ?? count <= 3;
  return (
    <details open={open} className={`mb-2.5 rounded-md border-l-2 bg-bg-2 px-3 py-2 ${TONE_BORDER[tone]}`}>
      <summary className={`cursor-pointer select-none text-xs font-semibold ${TONE_TEXT[tone]}`}>
        {title} <span className="font-normal text-ink-faint">({count})</span>
      </summary>
      <ul className="mt-2 space-y-1.5 text-[12.5px] leading-snug">{children}</ul>
    </details>
  );
}

const who = (list: string[]): string => list.join(', ');

export function ReportView({ report }: { report: AuditReport }) {
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge tone={outcomeTone(report.outcome)} className="!text-xs">{report.outcome}</Badge>
        <span className="text-xs text-ink-dim">Ciclo {report.cycle} · {report.rodadasExecutadas} rodada(s)</span>
      </div>
      {report.closeReason && <p className="mb-2 text-xs text-ink-dim">{report.closeReason}</p>}
      {report.participantsUsed.length > 0 && <p className="mb-3 text-[11px] text-ink-faint">Participantes: {who(report.participantsUsed)}</p>}

      <Block title="Consensos" tone="ok" count={report.consensos.length} defaultOpen>
        {report.consensos.map((c, i) => (
          <li key={i}>{c.texto}<div className="text-[11px] text-ink-faint">Sustentado por {who(c.sustentadoPor)}{c.argumentos.length > 0 && ` · argumentos ${c.argumentos.join(', ')}`}</div></li>
        ))}
      </Block>
      <Block title="Consensos parciais" tone="warn" count={report.consensosParciais.length} defaultOpen={report.consensos.length === 0 && report.consensosParciais.length <= 2}>
        {report.consensosParciais.map((c, i) => (
          <li key={i}>{c.texto}<div className="text-[11px] text-ink-faint">Concordam: {who(c.concordam) || '—'} · Divergem: {who(c.divergem) || '—'}</div></li>
        ))}
      </Block>
      <Block title="Divergências persistentes" tone="bad" count={report.divergencias.length} defaultOpen={false}>
        {report.divergencias.map((d, i) => <li key={i}><span className="text-ink-dim">{d.participante}:</span> {d.texto}</li>)}
      </Block>
      <Block title="Mudanças de posição" tone="brand" count={report.mudancasDePosicao.length} defaultOpen={false}>
        {report.mudancasDePosicao.map((m, i) => (
          <li key={i}>
            <span className="text-ink-dim">{m.participante}:</span> {m.de} <span className="text-ink-faint">→</span> {m.para}
            <div className="text-[11px] text-ink-faint">{m.justificativa}{m.motivador && ` (argumento ${m.motivador})`}</div>
          </li>
        ))}
      </Block>
      <Block title="Riscos levantados" tone="warn" count={report.riscos.length} defaultOpen={false}>
        {report.riscos.map((r, i) => <li key={i}>{r.texto} <span className="text-[11px] text-ink-faint">— {r.origem}</span></li>)}
      </Block>
      <Block title="Verificar externamente" tone="warn" count={report.verificarExternamente.length} defaultOpen={false}>
        {report.verificarExternamente.map((r, i) => <li key={i}>{r.texto} <span className="text-[11px] text-ink-faint">— {r.origem}</span></li>)}
      </Block>
      <Block title="Próximas ações" tone="neutral" count={report.proximasAcoes.length} defaultOpen={false}>
        {report.proximasAcoes.map((a, i) => <li key={i}>{a}</li>)}
      </Block>
      <Block title="Alertas" tone="warn" count={report.alertas.length} defaultOpen={false}>
        {report.alertas.map((a, i) => <li key={i}>{a}</li>)}
      </Block>
      <Block title="Falhas" tone="bad" count={report.falhas.length} defaultOpen>
        {report.falhas.map((f, i) => <li key={i}><span className="text-ink-dim">{f.participante}:</span> {f.erro}</li>)}
      </Block>
    </div>
  );
}
