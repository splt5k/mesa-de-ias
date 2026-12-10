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
  const [details, setDetails] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const e = turn.structured;
  if (!e) return turn.raw ? <Markdown text={turn.raw} /> : <p className="text-xs text-ink-faint">Sem resposta.</p>;

  if (isR1(e)) {
    const extraCount = e.argumentos.length + e.premissas.length + e.riscos.length + e.duvidas.length;
    return (
      <>
        <Markdown text={e.proposta || e.interpretacao} />
        <Acoes items={e.acoes_propostas} />
        {extraCount > 0 && (
          <div className="mt-2.5 border-t border-line/60 pt-2">
            <button type="button" className="text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
              {details ? 'Ocultar detalhes' : `Ver detalhes (${e.argumentos.length} arg.${e.riscos.length ? ` · ${e.riscos.length} riscos` : ''}${e.duvidas.length ? ` · ${e.duvidas.length} dúvidas` : ''})`}
            </button>
            {details && (
              <div className="mt-2 space-y-2.5">
                {e.interpretacao && e.proposta && <Sec title="Interpretação"><Markdown text={e.interpretacao} /></Sec>}
                {e.argumentos.length > 0 && <Sec title="Argumentos"><Args items={e.argumentos} /></Sec>}
                {e.premissas.length > 0 && <Sec title="Premissas"><Bullets items={e.premissas} /></Sec>}
                {e.riscos.length > 0 && <Sec title="Riscos" tone="text-warn"><Bullets items={e.riscos} /></Sec>}
                {e.duvidas.length > 0 && <Sec title="Dúvidas"><Bullets items={e.duvidas} /></Sec>}
                <button type="button" className="text-[11px] text-ink-faint hover:text-ink-dim" onClick={() => setShowRaw((v) => !v)}>
                  {showRaw ? 'Ocultar JSON original' : 'Ver JSON original'}
                </button>
                {showRaw && <pre className="max-h-60 overflow-auto rounded bg-bg-1 p-2 font-mono text-[11px] text-ink-dim">{turn.raw}</pre>}
              </div>
            )}
          </div>
        )}
      </>
    );
  }
  if (isDebate(e)) {
    const hasExtras = e.novos_riscos.length > 0 || e.pontos_sem_dados.length > 0;
    return (
      <>
        {!e.trouxe_argumento_novo && <p className="mb-2 text-xs text-warn">Sem argumento novo nesta rodada.</p>}
        {e.interacoes.length === 0 ? <p className="text-xs text-ink-faint">Nenhuma interação.</p> : (
          <ul className="space-y-2">
            {e.interacoes.map((i, k) => (
              <li key={k} className="text-[13.5px] leading-relaxed">
                <div className="mb-0.5 flex items-center gap-1.5">
                  <span className="rounded bg-bg-4 px-1 font-mono text-[10px] text-ink-dim">{i.alvo_argumento_id}</span>
                  <Badge tone={i.tipo === 'critica_advogado_diabo' ? 'devil' : i.tipo === 'contradicao' ? 'bad' : i.tipo === 'defesa' ? 'ok' : 'warn'}>{TIPO_INTERACAO[i.tipo]}</Badge>
                </div>
                <p className="text-ink">{i.texto}</p>
              </li>
            ))}
          </ul>
        )}
        <Acoes items={e.acoes_propostas} />
        {hasExtras && (
          <div className="mt-2.5 border-t border-line/60 pt-2">
            <button type="button" className="text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
              {details ? 'Ocultar riscos e lacunas' : `Ver riscos (${e.novos_riscos.length}) e pontos sem dados (${e.pontos_sem_dados.length})`}
            </button>
            {details && (
              <div className="mt-2 space-y-2">
                {e.novos_riscos.length > 0 && <Sec title="Novos riscos" tone="text-warn"><Bullets items={e.novos_riscos} /></Sec>}
                {e.pontos_sem_dados.length > 0 && <Sec title="Pontos sem dados"><Bullets items={e.pontos_sem_dados} /></Sec>}
              </div>
            )}
          </div>
        )}
      </>
    );
  }
  if (isRevisao(e)) {
    return (
      <>
        <div className="mb-2 flex items-center gap-2">
          {e.mudou_de_opiniao ? <Badge tone="warn">Mudou de opinião ({e.argumento_motivador_id})</Badge> : <Badge tone="ok">Manteve a posição</Badge>}
        </div>
        <Markdown text={e.posicao_final} />
        <Acoes items={e.acoes_propostas} />
        <div className="mt-2.5 border-t border-line/60 pt-2">
          <button type="button" className="text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
            {details ? 'Ocultar justificativa e divergências' : 'Ver justificativa e divergências'}
          </button>
          {details && (
            <div className="mt-2 space-y-2">
              {e.justificativa && <Sec title="Justificativa"><Markdown text={e.justificativa} /></Sec>}
              {e.mudou_de_opiniao && e.posicao_anterior_revisada && <Sec title="Posição anterior"><p className="text-xs text-ink-dim">{e.posicao_anterior_revisada}</p></Sec>}
              {e.concorda_com_participantes.length > 0 && <Sec title="Concorda com"><Bullets items={e.concorda_com_participantes} /></Sec>}
              {e.divergencias_remanescentes.length > 0 && <Sec title="Divergências" tone="text-bad"><Bullets items={e.divergencias_remanescentes} /></Sec>}
              {e.incertezas.length > 0 && <Sec title="Incertezas"><Bullets items={e.incertezas} /></Sec>}
            </div>
          )}
        </div>
      </>
    );
  }
  return null;
}

export const TurnCard = memo(function TurnCard({ turn }: { turn: Turn }) {
  const isChat = turn.kind === 'chat';
  const devil = turn.role === 'Advogado do Diabo';
  const failed = turn.status !== 'ok';
  const copy = (): void => {
    const text = !isChat && turn.structured ? structuredToMarkdown(turn.structured) : turn.raw;
    void copyText(text, 'Resposta copiada.');
  };

  return (
    <article className={`rounded-2xl border bg-bg-2 ${devil ? 'border-devil/50' : failed ? 'border-bad/50' : 'border-line'}`}>
      <header className="flex items-center gap-2 border-b border-line/70 px-3 py-1.5">
        <ProviderBadge provider={turn.provider} />
        {!isChat && devil && <Badge tone={roleTone(turn.role)}>{turn.role}</Badge>}
        {!isChat && !devil && <span className="text-[11px] text-ink-faint">{turn.role}</span>}
        {failed && <Badge tone="bad">{turn.status === 'timeout' ? 'Tempo esgotado' : turn.status === 'cancelado' ? 'Cancelado' : 'Erro'}</Badge>}
        <span className="ml-auto flex items-center gap-2">
          <span
            className="text-[11px] text-ink-faint"
            title={turn.usage?.totalTokens ? `Entrada: ${(turn.usage.inputTokens ?? 0).toLocaleString('pt-BR')} · Saída: ${(turn.usage.outputTokens ?? 0).toLocaleString('pt-BR')}` : undefined}
          >
            {fmtDuration(turn.durationMs)}
            {turn.usage?.totalTokens ? ` · ${turn.usage.totalTokens >= 1000 ? `${(turn.usage.totalTokens / 1000).toFixed(1).replace('.', ',')}k` : turn.usage.totalTokens} tok` : ''}
          </span>
          <IconButton icon="copy" label="Copiar" onClick={copy} />
        </span>
      </header>
      <div className="px-3.5 py-3">
        {turn.error && <Notice tone="bad" className="mb-2">{turn.error}</Notice>}
        {turn.parseWarning && <Notice tone="warn" className="mb-2">{turn.parseWarning}</Notice>}
        {turn.imageNotice && <Notice tone="neutral" className="mb-2">{turn.imageNotice}</Notice>}
        {isChat ? (
          turn.raw ? <Markdown text={turn.raw} /> : <p className="text-xs text-ink-faint">Sem resposta.</p>
        ) : (
          <Structured turn={turn} />
        )}
      </div>
    </article>
  );
});
