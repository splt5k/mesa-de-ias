import { memo, useState, type ReactNode } from 'react';
import { copyText } from '../lib/clipboard';
import { fmtDuration, roleTone } from '../lib/format';
import { acaoResumo, isDebate, isR1, isRevisao, structuredToMarkdown, TIPO_ACAO, TIPO_ARG, TIPO_INTERACAO } from '../lib/structured';
import type { AcaoProposta, Argumento, Turn } from '../lib/types';
import { Markdown } from './Markdown';
import { Badge, IconButton, Notice, ProviderBadge, Tabs } from './ui';

function Sec({ title, tone = '', children }: { title: string; tone?: string; children: ReactNode }) {
  return (
    <section className="mt-3 first:mt-0">
      <h4 className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${tone || 'text-ink-faint'}`}>{title}</h4>
      {children}
    </section>
  );
}

function Bullets({ items, tone }: { items: string[]; tone?: string }) {
  if (items.length === 0) return <p className="text-xs text-ink-faint">Nenhum item.</p>;
  return <ul className={`list-disc space-y-1 pl-5 text-[13.5px] leading-snug ${tone ?? ''}`}>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>;
}

const ARG_TONE = { fato: 'ok', hipotese: 'warn', opiniao: 'neutral' } as const;

function Args({ items }: { items: Argumento[] }) {
  if (items.length === 0) return <p className="text-xs text-ink-faint">Nenhum argumento.</p>;
  return (
    <ul className="space-y-1.5">
      {items.map((a) => (
        <li key={a.id} className="flex items-start gap-2 text-[13.5px] leading-snug">
          <span className="mt-px shrink-0 rounded bg-bg-4 px-1 font-mono text-[11px] text-ink-dim">{a.id}</span>
          <Badge tone={ARG_TONE[a.tipo]} className="mt-px">{TIPO_ARG[a.tipo]}</Badge>
          <span className="min-w-0">{a.texto}</span>
        </li>
      ))}
    </ul>
  );
}

function Acoes({ items }: { items: AcaoProposta[] }) {
  if (items.length === 0) return null;
  return (
    <Sec title="Ações propostas">
      <ul className="space-y-1">
        {items.map((a, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="brand">{TIPO_ACAO[a.tipo]}</Badge><span className="font-mono text-ink-dim">{acaoResumo(a)}</span>
          </li>
        ))}
      </ul>
    </Sec>
  );
}

function Structured({ turn }: { turn: Turn }) {
  const e = turn.structured;
  if (!e) return <p className="text-xs text-ink-faint">Sem estrutura reconhecida. Veja a resposta original.</p>;
  if (isR1(e)) {
    return (
      <>
        <Sec title="Interpretação"><Markdown text={e.interpretacao} /></Sec>
        <Sec title="Proposta"><Markdown text={e.proposta} /></Sec>
        <Sec title="Argumentos"><Args items={e.argumentos} /></Sec>
        {e.premissas.length > 0 && <Sec title="Premissas"><Bullets items={e.premissas} /></Sec>}
        {e.riscos.length > 0 && <Sec title="Riscos" tone="text-warn"><Bullets items={e.riscos} /></Sec>}
        {e.duvidas.length > 0 && <Sec title="Dúvidas"><Bullets items={e.duvidas} /></Sec>}
        <Acoes items={e.acoes_propostas} />
      </>
    );
  }
  if (isDebate(e)) {
    return (
      <>
        {!e.trouxe_argumento_novo && <Notice tone="warn" className="mb-2">Sem argumento novo nesta rodada.</Notice>}
        <Sec title="Interações">
          {e.interacoes.length === 0 ? <p className="text-xs text-ink-faint">Nenhuma interação.</p> : (
            <ul className="space-y-1.5">
              {e.interacoes.map((i, k) => (
                <li key={k} className="flex items-start gap-2 text-[13.5px] leading-snug">
                  <span className="mt-px shrink-0 rounded bg-bg-4 px-1 font-mono text-[11px] text-ink-dim">{i.alvo_argumento_id}</span>
                  <Badge tone={i.tipo === 'critica_advogado_diabo' ? 'devil' : i.tipo === 'contradicao' ? 'bad' : i.tipo === 'defesa' ? 'ok' : 'warn'} className="mt-px">{TIPO_INTERACAO[i.tipo]}</Badge>
                  <span className="min-w-0">{i.texto}</span>
                </li>
              ))}
            </ul>
          )}
        </Sec>
        {e.novos_riscos.length > 0 && <Sec title="Novos riscos" tone="text-warn"><Bullets items={e.novos_riscos} /></Sec>}
        {e.pontos_sem_dados.length > 0 && <Sec title="Pontos sem dados"><Bullets items={e.pontos_sem_dados} /></Sec>}
        <Acoes items={e.acoes_propostas} />
      </>
    );
  }
  if (isRevisao(e)) {
    return (
      <>
        <Sec title="Posição final"><Markdown text={e.posicao_final} /></Sec>
        <Sec title="Mudança de opinião">
          {e.mudou_de_opiniao ? (
            <div className="space-y-1 text-[13.5px]">
              <Badge tone="warn">Mudou de opinião</Badge>
              <p><span className="text-ink-dim">Posição anterior revisada:</span> {e.posicao_anterior_revisada}</p>
              <p><span className="text-ink-dim">Argumento motivador:</span> <span className="font-mono">{e.argumento_motivador_id}</span></p>
            </div>
          ) : <Badge tone="ok">Manteve a posição</Badge>}
        </Sec>
        <Sec title="Justificativa"><Markdown text={e.justificativa} /></Sec>
        {e.concorda_com_participantes.length > 0 && <Sec title="Concorda com"><Bullets items={e.concorda_com_participantes} /></Sec>}
        {e.divergencias_remanescentes.length > 0 && <Sec title="Divergências remanescentes" tone="text-bad"><Bullets items={e.divergencias_remanescentes} /></Sec>}
        {e.incertezas.length > 0 && <Sec title="Incertezas"><Bullets items={e.incertezas} /></Sec>}
        <Acoes items={e.acoes_propostas} />
      </>
    );
  }
  return null;
}

export const TurnCard = memo(function TurnCard({ turn }: { turn: Turn }) {
  const [tab, setTab] = useState<'estruturado' | 'bruto'>(turn.structured ? 'estruturado' : 'bruto');
  const devil = turn.role === 'Advogado do Diabo';
  const failed = turn.status !== 'ok';
  const copy = (): void => {
    const text = tab === 'estruturado' && turn.structured ? structuredToMarkdown(turn.structured) : turn.raw;
    void copyText(text, 'Resposta copiada.');
  };

  return (
    <article className={`rounded-lg border bg-bg-2 ${devil ? 'border-devil/50' : failed ? 'border-bad/50' : 'border-line'}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2">
        <ProviderBadge provider={turn.provider} />
        {turn.model && <span className="font-mono text-[11px] text-ink-dim">{turn.model}</span>}
        <span className="text-sm font-medium">{turn.label}</span>
        <Badge tone={roleTone(turn.role)}>{turn.role}</Badge>
        <span className="text-[11px] text-ink-faint">
          Etapa {turn.stage}{turn.round > 0 ? ` · Rodada ${turn.round}` : ''} · {fmtDuration(turn.durationMs)}
        </span>
        {failed && <Badge tone="bad">{turn.status === 'timeout' ? 'Tempo esgotado' : turn.status === 'cancelado' ? 'Cancelado' : 'Erro'}</Badge>}
        <span className="ml-auto flex items-center gap-1">
          <Tabs tabs={[{ id: 'estruturado' as const, label: 'Estruturado' }, { id: 'bruto' as const, label: 'Resposta original' }]} value={tab} onChange={setTab} />
          <IconButton icon="copy" label="Copiar" onClick={copy} />
        </span>
      </header>
      <div className="px-3 py-3">
        {turn.error && <Notice tone="bad" className="mb-2">{turn.error}</Notice>}
        {turn.parseWarning && <Notice tone="warn" className="mb-2"><span className="font-medium">Aviso de leitura:</span> {turn.parseWarning}</Notice>}
        {turn.imageNotice && <Notice tone="neutral" className="mb-2">{turn.imageNotice}</Notice>}
        {tab === 'estruturado' ? <Structured turn={turn} /> : turn.raw ? <Markdown text={turn.raw} /> : <p className="text-xs text-ink-faint">Sem resposta.</p>}
      </div>
    </article>
  );
});
