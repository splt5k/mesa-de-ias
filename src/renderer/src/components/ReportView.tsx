import type { ReactNode } from 'react';
import { outcomeTone, type Tone } from '../lib/format';
import type { AuditReport } from '../lib/types';
import { Badge, TONE_BORDER, TONE_TEXT } from './ui';

function Block({ title, tone, count, children }: { title: string; tone: Tone; count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <section className={`mb-3 rounded-md border-l-2 bg-bg-2 px-3 py-2 ${TONE_BORDER[tone]}`}>
      <h4 className={`mb-1.5 text-xs font-semibold ${TONE_TEXT[tone]}`}>{title} <span className="font-normal text-ink-faint">({count})</span></h4>
      <ul className="space-y-1.5 text-[13px] leading-snug">{children}</ul>
    </section>
  );
}

const who = (list: string[]): string => list.join(', ');

export function ReportView({ report }: { report: AuditReport }) {
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge tone={outcomeTone(report.outcome)} className="!text-xs">{report.outcome}</Badge>
        <span className="text-xs text-ink-dim">Ciclo {report.cycle} · {report.rodadasExecutadas} rodada(s)</span>
      </div>
      {report.closeReason && <p className="mb-3 text-xs text-ink-dim">{report.closeReason}</p>}
      {report.participantsUsed.length > 0 && <p className="mb-3 text-xs text-ink-faint">Participantes: {who(report.participantsUsed)}</p>}

      <Block title="Consensos" tone="ok" count={report.consensos.length}>
        {report.consensos.map((c, i) => (
          <li key={i}>{c.texto}<div className="text-[11px] text-ink-faint">Sustentado por {who(c.sustentadoPor)}{c.argumentos.length > 0 && ` · argumentos ${c.argumentos.join(', ')}`}</div></li>
        ))}
      </Block>
      <Block title="Consensos parciais" tone="warn" count={report.consensosParciais.length}>
        {report.consensosParciais.map((c, i) => (
          <li key={i}>{c.texto}<div className="text-[11px] text-ink-faint">Concordam: {who(c.concordam) || '—'} · Divergem: {who(c.divergem) || '—'}</div></li>
        ))}
      </Block>
      <Block title="Divergências persistentes" tone="bad" count={report.divergencias.length}>
        {report.divergencias.map((d, i) => <li key={i}><span className="text-ink-dim">{d.participante}:</span> {d.texto}</li>)}
      </Block>
      <Block title="Mudanças de posição" tone="brand" count={report.mudancasDePosicao.length}>
        {report.mudancasDePosicao.map((m, i) => (
          <li key={i}>
            <span className="text-ink-dim">{m.participante}:</span> {m.de} <span className="text-ink-faint">→</span> {m.para}
            <div className="text-[11px] text-ink-faint">{m.justificativa}{m.motivador && ` (argumento ${m.motivador})`}</div>
          </li>
        ))}
      </Block>
      <Block title="Riscos levantados" tone="warn" count={report.riscos.length}>
        {report.riscos.map((r, i) => <li key={i}>{r.texto} <span className="text-[11px] text-ink-faint">— {r.origem}</span></li>)}
      </Block>
      <Block title="Verificar externamente" tone="warn" count={report.verificarExternamente.length}>
        {report.verificarExternamente.map((r, i) => <li key={i}>{r.texto} <span className="text-[11px] text-ink-faint">— {r.origem}</span></li>)}
      </Block>
      <Block title="Alertas" tone="warn" count={report.alertas.length}>
        {report.alertas.map((a, i) => <li key={i}>{a}</li>)}
      </Block>
      <Block title="Falhas" tone="bad" count={report.falhas.length}>
        {report.falhas.map((f, i) => <li key={i}><span className="text-ink-dim">{f.participante}:</span> {f.erro}</li>)}
      </Block>
      <Block title="Próximas ações" tone="neutral" count={report.proximasAcoes.length}>
        {report.proximasAcoes.map((a, i) => <li key={i}>{a}</li>)}
      </Block>
    </div>
  );
}
