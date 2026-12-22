import { memo, useState, type ReactNode } from 'react';
import { copyText } from '../lib/clipboard';
import { fmtDuration, PROVIDER_COLOR, roleTone } from '../lib/format';
import { acaoResumo, isDebate, isR1, isRevisao, parseProgressiveVerdict, structuredToMarkdown, TIPO_ACAO, TIPO_ARG, TIPO_INTERACAO } from '../lib/structured';
import type { AcaoProposta, Argumento, ProviderId, Turn } from '../lib/types';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { Badge, Button, IconButton, Notice, ProviderBadge } from './ui';

function fmtTok(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}k` : String(n);
}

function CopyableCodeBlock({ code, label = 'Comando' }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = (): void => {
    void copyText(code, `${label} copiado.`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="mt-2">
      <div className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-ink-faint">
        <span>{label}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-normal normal-case tracking-normal text-ink-dim hover:bg-bg-3 hover:text-ink"
          aria-label={`Copiar ${label.toLowerCase()}`}
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre className="cmd-block overflow-x-auto rounded-md px-3 py-2 text-[12px] leading-relaxed text-ink">{code}</pre>
    </div>
  );
}

function Sec({ title, tone = '', children }: { title: string; tone?: string; children: ReactNode }) {
  return (
    <section className="mt-2.5 first:mt-0">
      <h4 className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${tone || 'text-ink-faint'}`}>{title}</h4>
      {children}
    </section>
  );
}

function Bullets({ items, tone }: { items: string[]; tone?: string }) {
  if (items.length === 0) return <p className="text-xs text-ink-faint">Nenhum item.</p>;
  return <ul className={`list-disc space-y-1 pl-5 text-[13px] leading-snug ${tone ?? ''}`}>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>;
}

const ARG_TONE = { fato: 'ok', hipotese: 'warn', opiniao: 'neutral' } as const;

function Args({ items }: { items: Argumento[] }) {
  if (items.length === 0) return <p className="text-xs text-ink-faint">Nenhum argumento.</p>;
  return (
    <ul className="space-y-1.5">
      {items.map((a) => (
        <li key={a.id} className="flex items-start gap-2 text-[13px] leading-snug">
          <span className="mt-px shrink-0 rounded bg-bg-3 px-1 font-mono text-[10px] text-ink-dim">{a.id}</span>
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
            <Badge tone="brand">{TIPO_ACAO[a.tipo]}</Badge>
            <code className="font-mono text-ink-dim">{acaoResumo(a)}</code>
          </li>
        ))}
      </ul>
    </Sec>
  );
}

function looksLikeCommand(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('```')) return false;
  const lines = trimmed.split('\n');
  if (lines.length > 6) return false;
  return /^(git|npm|pnpm|yarn|docker|curl|ssh|ls|cd|cat|ps|Get-|Set-|New-|Remove-|systemctl|journalctl|python|node|npx|dotnet|pytest|grep|rg|find|chmod|chown|mkdir|rm|cp|mv|echo|powershell|bash|sh)\b/i.test(trimmed);
}

function ProgressiveBody({ raw }: { raw: string }) {
  const [showSteps, setShowSteps] = useState(false);
  if (!raw.trim()) return <p className="text-xs text-ink-faint">Sem resposta.</p>;
  const parsed = parseProgressiveVerdict(raw);
  if (!parsed.hasSections) {
    return <Markdown text={raw} />;
  }
  const cleanCmd = parsed.command
    .replace(/^```[\w-]*\s*\n?/, '')
    .replace(/\n?```\s*$/, '')
    .trim();
  const verIsCmd = looksLikeCommand(parsed.verification);

  return (
    <div>
      {/* Bloco 1: Veredito (sempre visivel) */}
      <div>
        {parsed.verdict && <Markdown text={parsed.verdict} />}
        {cleanCmd && <CopyableCodeBlock code={cleanCmd} label="Comando" />}
        {parsed.verification && (
          verIsCmd
            ? <CopyableCodeBlock code={parsed.verification.trim()} label="Verificação" />
            : (
              <div className="mt-2">
                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-faint">Verificação</div>
                <Markdown text={parsed.verification} />
              </div>
            )
        )}
      </div>

      {/* Bloco 2: Passos / Detalhes (expansivel) */}
      {parsed.details.trim() && (
        <div className="turn-divider mt-3 pt-2">
          <button
            type="button"
            onClick={() => setShowSteps((v) => !v)}
            className="inline-flex items-center gap-1 text-xs text-ink-dim hover:text-ink"
          >
            <Icon name={showSteps ? 'chevronDown' : 'chevronRight'} size={13} />
            {showSteps ? 'Ocultar passos / detalhes' : 'Passos / detalhes'}
          </button>
          {showSteps && (
            <div className="mt-2">
              <Markdown text={parsed.details} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StructuredMesa({ turn }: { turn: Turn }) {
  const [details, setDetails] = useState(false);
  const e = turn.structured;
  if (!e) return <ProgressiveBody raw={turn.raw} />;

  if (isR1(e)) {
    const extraCount = e.argumentos.length + e.premissas.length + e.riscos.length + e.duvidas.length;
    return (
      <div>
        <Markdown text={e.proposta || e.interpretacao} />
        <Acoes items={e.acoes_propostas} />
        {extraCount > 0 && (
          <div className="turn-divider mt-3 pt-2">
            <button type="button" className="inline-flex items-center gap-1 text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
              <Icon name={details ? 'chevronDown' : 'chevronRight'} size={13} />
              {details ? 'Ocultar passos e argumentos' : `Passos / argumentos (${e.argumentos.length} arg.${e.riscos.length ? ` · ${e.riscos.length} riscos` : ''}${e.duvidas.length ? ` · ${e.duvidas.length} dúvidas` : ''})`}
            </button>
            {details && (
              <div className="mt-2 space-y-2.5">
                {e.interpretacao && e.proposta && <Sec title="Interpretação"><Markdown text={e.interpretacao} /></Sec>}
                {e.argumentos.length > 0 && <Sec title="Argumentos"><Args items={e.argumentos} /></Sec>}
                {e.premissas.length > 0 && <Sec title="Premissas"><Bullets items={e.premissas} /></Sec>}
                {e.riscos.length > 0 && <Sec title="Riscos" tone="text-warn"><Bullets items={e.riscos} /></Sec>}
                {e.duvidas.length > 0 && <Sec title="Dúvidas"><Bullets items={e.duvidas} /></Sec>}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
  if (isDebate(e)) {
    const hasExtras = e.novos_riscos.length > 0 || e.pontos_sem_dados.length > 0;
    return (
      <div>
        {!e.trouxe_argumento_novo && <p className="mb-2 text-xs text-warn">Sem argumento novo nesta rodada.</p>}
        {e.interacoes.length === 0 ? <p className="text-xs text-ink-faint">Nenhuma interação.</p> : (
          <ul className="space-y-2">
            {e.interacoes.map((i, k) => (
              <li key={k} className="text-[13px] leading-relaxed">
                <div className="mb-0.5 flex items-center gap-1.5">
                  <span className="rounded bg-bg-3 px-1 font-mono text-[10px] text-ink-dim">{i.alvo_argumento_id}</span>
                  <Badge tone={i.tipo === 'critica_advogado_diabo' ? 'devil' : i.tipo === 'contradicao' ? 'bad' : i.tipo === 'defesa' ? 'ok' : 'warn'}>{TIPO_INTERACAO[i.tipo]}</Badge>
                </div>
                <p className="text-ink">{i.texto}</p>
              </li>
            ))}
          </ul>
        )}
        <Acoes items={e.acoes_propostas} />
        {hasExtras && (
          <div className="turn-divider mt-3 pt-2">
            <button type="button" className="inline-flex items-center gap-1 text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
              <Icon name={details ? 'chevronDown' : 'chevronRight'} size={13} />
              {details ? 'Ocultar riscos e lacunas' : `Riscos (${e.novos_riscos.length}) e lacunas (${e.pontos_sem_dados.length})`}
            </button>
            {details && (
              <div className="mt-2 space-y-2">
                {e.novos_riscos.length > 0 && <Sec title="Novos riscos" tone="text-warn"><Bullets items={e.novos_riscos} /></Sec>}
                {e.pontos_sem_dados.length > 0 && <Sec title="Pontos sem dados"><Bullets items={e.pontos_sem_dados} /></Sec>}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
  if (isRevisao(e)) {
    return (
      <div>
        <div className="mb-2 flex items-center gap-2">
          {e.mudou_de_opiniao ? <Badge tone="warn">Mudou de opinião ({e.argumento_motivador_id})</Badge> : <Badge tone="ok">Manteve a posição</Badge>}
        </div>
        <Markdown text={e.posicao_final} />
        <Acoes items={e.acoes_propostas} />
        <div className="turn-divider mt-3 pt-2">
          <button type="button" className="inline-flex items-center gap-1 text-xs text-ink-dim hover:text-ink" onClick={() => setDetails((v) => !v)}>
            <Icon name={details ? 'chevronDown' : 'chevronRight'} size={13} />
            {details ? 'Ocultar justificativa e divergências' : 'Justificativa e divergências'}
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
      </div>
    );
  }
  return null;
}

const PROVIDER_INITIAL: Record<ProviderId, string> = { claude: 'C', codex: 'X', gemini: 'G' };

export interface TurnCardProps {
  turn: Turn;
  streaming?: boolean;
  onStop?: () => void;
  onExpandContext?: (turnId: string) => void;
  onEscalateMesa?: (turnId: string) => void;
  onToggleContextInclude?: (turnId: string, included: boolean) => void;
}

export const TurnCard = memo(function TurnCard({
  turn,
  streaming = false,
  onStop,
  onExpandContext,
  onEscalateMesa,
  onToggleContextInclude
}: TurnCardProps) {
  const [showRaw, setShowRaw] = useState(false);
  const isProgressive = turn.kind === 'chat' || turn.kind === 'duplo';
  const devil = turn.role === 'Advogado do Diabo';
  const interrupted = turn.status === 'interrompido' || Boolean(turn.partial);
  const failed = !streaming && !interrupted && turn.status !== 'ok';
  const totalTokens = turn.usage?.totalTokens ?? ((turn.usage?.inputTokens ?? 0) + (turn.usage?.outputTokens ?? 0));
  const tokLabel = totalTokens > 0 ? `${fmtTok(totalTokens)} ${turn.usage?.estimated ? 'est.' : 'real'}` : '';
  const cacheRead = turn.usage?.cacheReadTokens ?? 0;

  const copy = (): void => {
    const text = !isProgressive && turn.structured ? structuredToMarkdown(turn.structured) : turn.raw;
    void copyText(text, 'Resposta copiada.');
  };

  // No maximo 1 acao de rodape por turno
  const hasFooterAction = !streaming && (Boolean(turn.canExpandContext) || Boolean(turn.suggestMesa));

  return (
    <article
      className={`rounded-xl border bg-bg-1/80 transition-colors ${
        streaming
          ? 'border-brand/50'
          : devil
            ? 'border-devil/45'
            : failed
              ? 'border-bad/45'
              : interrupted
                ? 'border-warn/40'
                : 'border-line/80'
      }`}
    >
      {/* Cabecalho limpo */}
      <header className="flex flex-wrap items-center gap-2 border-b border-line/50 px-3.5 py-2">
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line bg-bg-2 text-[10px] font-semibold"
          style={{ color: PROVIDER_COLOR[turn.provider] }}
        >
          {PROVIDER_INITIAL[turn.provider]}
        </span>
        <ProviderBadge provider={turn.provider} />
        {!isProgressive && devil && <Badge tone={roleTone(turn.role)}>{turn.role}</Badge>}
        {!isProgressive && !devil && <span className="text-[11px] text-ink-faint">{turn.role}</span>}
        {streaming && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-brand">
            <span className="dot-live h-1.5 w-1.5 rounded-full bg-brand" />
            Respondendo...
          </span>
        )}
        {interrupted && <Badge tone="warn">interrompido</Badge>}
        {failed && <Badge tone="bad">{turn.status === 'timeout' ? 'Tempo esgotado' : turn.status === 'cancelado' ? 'Cancelado' : 'Erro'}</Badge>}
        {turn.riskEscalated && (
          <Badge tone="warn" title={turn.riskReason || 'Escalada por detecção de risco'}>
            <Icon name="shield" size={10} />
            Revisão Duplo ({turn.riskReason || 'risco'})
          </Badge>
        )}

        <span className="ml-auto flex items-center gap-2 text-[11px] text-ink-faint">
          {tokLabel && (
            <span
              title={`Entrada: ${(turn.usage?.inputTokens ?? 0).toLocaleString('pt-BR')} · Saída: ${(turn.usage?.outputTokens ?? 0).toLocaleString('pt-BR')}${cacheRead > 0 ? ` · Cache lido: ${cacheRead.toLocaleString('pt-BR')}` : ''}`}
            >
              {tokLabel}
              {cacheRead > 0 ? ` · cache: ${fmtTok(cacheRead)}` : ''}
            </span>
          )}
          {!streaming && turn.durationMs > 0 && <span>{fmtDuration(turn.durationMs)}</span>}
          {streaming && onStop && (
            <Button size="sm" variant="danger" icon="stop" className="!px-2 !py-0.5 !text-[11px]" onClick={onStop}>
              Parar
            </Button>
          )}
          {!streaming && <IconButton icon="copy" label="Copiar resposta" size={13} onClick={copy} />}
        </span>
      </header>

      {/* Corpo em 3 blocos sem cards aninhados */}
      <div className="px-4 py-3">
        {turn.error && <Notice tone="bad" className="mb-2.5">{turn.error}</Notice>}
        {turn.parseWarning && <Notice tone="warn" className="mb-2.5">{turn.parseWarning}</Notice>}
        {turn.imageNotice && <Notice tone="neutral" className="mb-2.5">{turn.imageNotice}</Notice>}

        {/* Bloco 1 + Bloco 2 */}
        {isProgressive ? <ProgressiveBody raw={turn.raw} /> : <StructuredMesa turn={turn} />}

        {/* Controle para incluir turno interrompido no proximo contexto */}
        {interrupted && onToggleContextInclude && (
          <div className="turn-divider mt-3 flex items-center gap-2 pt-2 text-xs text-ink-dim">
            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none hover:text-ink">
              <input
                type="checkbox"
                checked={!turn.excludedFromContext}
                onChange={(e) => onToggleContextInclude(turn.id, e.target.checked)}
              />
              Incluir no próximo contexto
            </label>
          </div>
        )}

        {/* Bloco 3: Bruto / Deliberacao / Terminal (recolhido por padrao) */}
        {!streaming && turn.raw && (
          <div className="turn-divider mt-2.5 pt-2">
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-ink-faint hover:text-ink-dim"
            >
              <Icon name={showRaw ? 'chevronDown' : 'chevronRight'} size={12} />
              {showRaw ? 'Ocultar bruto / terminal' : 'Bruto / deliberação / terminal'}
            </button>
            {showRaw && (
              <pre className="cmd-block mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md p-2.5 text-[11px] leading-relaxed text-ink-dim">
                {turn.raw}
              </pre>
            )}
          </div>
        )}

        {/* Acao de rodape (no maximo 1 por turno) */}
        {hasFooterAction && (
          <div className="turn-divider mt-2.5 flex items-center justify-end pt-2">
            {turn.canExpandContext ? (
              <Button
                size="sm"
                variant="secondary"
                icon="sparkles"
                onClick={() => onExpandContext?.(turn.id)}
              >
                Expandir contexto (+{turn.canExpandContext.estimatedTokens.toLocaleString('pt-BR')} tokens est.)
              </Button>
            ) : turn.suggestMesa ? (
              <Button
                size="sm"
                variant="secondary"
                icon="sparkles"
                title={turn.suggestMesa.reason}
                onClick={() => onEscalateMesa?.(turn.id)}
              >
                Escalar para Mesa (+{turn.suggestMesa.estimatedTokens.toLocaleString('pt-BR')} tokens est.)
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </article>
  );
});
