import type { EstruturaDebate, EstruturaR1, EstruturaRevisao, MeetingEvent, Turn } from '../../shared/types';

export const normText = (t: string): string =>
  t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

const tokens = (t: string) => new Set(normText(t).split(' ').filter((w) => w.length > 2));

/** Similaridade de Jaccard sobre tokens normalizados (0..1). */
export function similarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

const EMPTY_AGREEMENT = /^(concordo|de acordo|correto|exato|isso mesmo|sem objecoes|nada a acrescentar|apoio)\b[\s\S]{0,40}$/;
export function isEmptyAgreement(text: string): boolean {
  const n = normText(text);
  return n.length < 12 || EMPTY_AGREEMENT.test(n);
}

const debateOf = (t: Turn) => (t.structured as EstruturaDebate | null);
const turnText = (t: Turn): string => {
  const d = debateOf(t);
  return d ? d.interacoes.map((i) => i.texto).join(' ') + ' ' + d.novos_riscos.join(' ') : t.raw;
};

export interface RoundProgress {
  progress: boolean;
  reason: string;
  newRisks: string[];
  emptyAgreements: Record<string, number>;
}

/**
 * Determina se uma rodada trouxe avanço real.
 * Sem avanço = (nenhum trouxe_argumento_novo=true e nenhum risco novo) OU repetição textual
 * (similaridade >= 0.85 com a rodada anterior para todos que responderam).
 */
export function evaluateRound(cur: Turn[], prev: Turn[], seenRisks: Set<string>): RoundProgress {
  const ok = cur.filter((t) => t.status === 'ok');
  const newRisks: string[] = [];
  const empty: Record<string, number> = {};
  let claimed = false;
  for (const t of ok) {
    const d = debateOf(t);
    if (!d) continue;
    for (const r of d.novos_riscos) {
      const k = normText(r);
      if (k && !seenRisks.has(k)) {
        seenRisks.add(k);
        newRisks.push(r);
      }
    }
    const substantive = d.interacoes.filter((i) => !isEmptyAgreement(i.texto));
    const emptyCount = d.interacoes.length - substantive.length;
    if (emptyCount) empty[t.label] = emptyCount;
    // "argumento novo" só vale se houver interação substantiva (concordância vazia não conta)
    if (d.trouxe_argumento_novo && substantive.length > 0) claimed = true;
  }
  let repeated = false;
  if (prev.length && ok.length) {
    const sims = ok.map((t) => {
      const p = prev.find((x) => x.provider === t.provider && x.status === 'ok');
      return p ? similarity(turnText(t), turnText(p)) : 0;
    });
    repeated = sims.every((s) => s >= 0.85);
  }
  if (!ok.length) return { progress: false, reason: 'Nenhuma resposta válida na rodada.', newRisks, emptyAgreements: empty };
  if (repeated) return { progress: false, reason: 'Similaridade textual >= 85% com a rodada anterior (repetição).', newRisks, emptyAgreements: empty };
  if (!claimed && newRisks.length === 0) return { progress: false, reason: 'Nenhum participante trouxe argumento novo nem novos riscos.', newRisks, emptyAgreements: empty };
  return { progress: true, reason: 'Houve argumento novo ou novos riscos.', newRisks, emptyAgreements: empty };
}

export interface ExecutiveState {
  branchId: string;
  checkpointId: string;
  contextHash: string;
  chairDecisions: string[];
  acceptedProposals: string[];
  arguments: { id: string; tipo: string; status: 'aceito' | 'refutado' | 'aberto'; texto: string }[];
  risks: string[];
  lastCycleSummary: string;
}

const EXEC_CACHE_MAX = 64;
const execStateCache = new Map<string, ExecutiveState>();

function clipField(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '...[cortado]' : clean;
}

function isTurnExcluded(t: Turn): boolean {
  if (t.excludedFromContext === true) return true;
  if ((t.status === 'interrompido' || t.status === 'cancelado') && t.excludedFromContext !== false) return true;
  return false;
}

/** Constroi o Executive State de forma 100% deterministica (zero chamada de LLM). */
export function buildExecutiveState(opts: {
  events: MeetingEvent[];
  branchId?: string;
  checkpointId?: string;
  contextHash?: string;
}): ExecutiveState {
  const branchId = opts.branchId ?? '';
  const checkpointId = opts.checkpointId ?? '';
  const contextHash = opts.contextHash ?? '';
  const lastEventId = opts.events.length ? opts.events[opts.events.length - 1].id : '';
  const cacheKey = `${branchId}:${checkpointId}:${contextHash}:${opts.events.length}:${lastEventId}`;
  const cached = execStateCache.get(cacheKey);
  if (cached) return cached;

  const chairDecisions: string[] = [];
  const seenChair = new Set<string>();
  const rawArgs: { id: string; tipo: string; texto: string }[] = [];
  const argInteractions = new Map<string, { lastContradiction: number; lastDefense: number; hasCritique: boolean }>();
  const risks: string[] = [];
  const seenRiskKeys = new Set<string>();

  let maxCycle = 0;
  let stepIdx = 0;

  for (const ev of opts.events) {
    if (ev.cycle > maxCycle) maxCycle = ev.cycle;
    if (ev.type === 'chair' && ev.kind === 'diretriz' && ev.text.trim()) {
      const literal = ev.text.trim();
      if (!seenChair.has(literal)) {
        seenChair.add(literal);
        chairDecisions.push(literal);
      }
      continue;
    }
    if (ev.type !== 'turn') continue;
    if (isTurnExcluded(ev) || ev.status !== 'ok' || !ev.structured) continue;

    if (ev.kind === 'analise') {
      const r1 = ev.structured as EstruturaR1;
      for (const a of r1.argumentos ?? []) {
        if (!a.id || !a.texto?.trim()) continue;
        rawArgs.push({ id: a.id, tipo: a.tipo, texto: clipField(a.texto, 300) });
      }
      for (const r of r1.riscos ?? []) {
        const k = normText(r);
        if (k && !seenRiskKeys.has(k)) {
          seenRiskKeys.add(k);
          risks.push(clipField(r, 300));
        }
      }
    } else if (ev.kind === 'debate' || ev.kind === 'advogado') {
      const deb = ev.structured as EstruturaDebate;
      for (const it of deb.interacoes ?? []) {
        stepIdx++;
        const target = it.alvo_argumento_id?.trim();
        if (!target) continue;
        const st = argInteractions.get(target) ?? { lastContradiction: -1, lastDefense: -1, hasCritique: false };
        if (it.tipo === 'contradicao') st.lastContradiction = stepIdx;
        else if (it.tipo === 'defesa') st.lastDefense = stepIdx;
        else if (it.tipo === 'critica_advogado_diabo' || it.tipo === 'questionamento' || it.tipo === 'pedido_evidencia') st.hasCritique = true;
        argInteractions.set(target, st);
      }
      for (const r of deb.novos_riscos ?? []) {
        const k = normText(r);
        if (k && !seenRiskKeys.has(k)) {
          seenRiskKeys.add(k);
          risks.push(clipField(r, 300));
        }
      }
    }
  }

  const argsWithStatus: ExecutiveState['arguments'] = rawArgs.map((a) => {
    const info = argInteractions.get(a.id);
    let status: 'aceito' | 'refutado' | 'aberto' = 'aceito';
    if (info) {
      if (info.lastContradiction > info.lastDefense) status = 'refutado';
      else if (info.hasCritique || info.lastContradiction >= 0) status = 'aberto';
    }
    return { ...a, status };
  });

  // Propostas aceitas do ultimo ciclo ok (preferencia: revisao.posicao_final > analise.proposta)
  const acceptedProposals: string[] = [];
  const seenProps = new Set<string>();
  const lastCycleTurns = opts.events.filter((e): e is Turn => e.type === 'turn' && e.cycle === maxCycle && !isTurnExcluded(e) && e.status === 'ok');
  const revTurns = lastCycleTurns.filter((t) => t.kind === 'revisao' && t.structured);
  const propSources = revTurns.length ? revTurns : lastCycleTurns.filter((t) => t.kind === 'analise' && t.structured);
  for (const t of propSources) {
    const rawProp = t.kind === 'revisao' ? (t.structured as EstruturaRevisao).posicao_final : (t.structured as EstruturaR1).proposta;
    if (!rawProp?.trim()) continue;
    const clipped = clipField(rawProp, 800);
    const k = normText(clipped);
    if (k && !seenProps.has(k)) {
      seenProps.add(k);
      acceptedProposals.push(`${t.label}: ${clipped}`);
    }
  }

  // Resumo deterministico do ultimo ciclo
  let lastCycleSummary = '';
  const lastReport = [...opts.events].reverse().find((e) => e.type === 'report' && e.cycle === maxCycle);
  if (lastReport && lastReport.type === 'report') {
    const rep = lastReport.report;
    const parts = [
      `Ciclo ${rep.cycle}: ${rep.outcome}`,
      rep.closeReason ? `Motivo: ${clipField(rep.closeReason, 200)}` : '',
      rep.consensos.length ? `Consenso: ${clipField(rep.consensos[0].texto, 350)}` : ''
    ].filter(Boolean);
    lastCycleSummary = clipField(parts.join(' | '), 800);
  } else if (lastCycleTurns.length) {
    const summaryParts = lastCycleTurns.slice(-3).map((t) => {
      if (t.kind === 'chat' || t.kind === 'duplo') return `${t.label}: ${clipField(t.raw, 220)}`;
      if (t.kind === 'revisao' && t.structured) return `${t.label}: ${clipField((t.structured as EstruturaRevisao).posicao_final, 220)}`;
      if (t.kind === 'analise' && t.structured) return `${t.label}: ${clipField((t.structured as EstruturaR1).proposta, 220)}`;
      return '';
    }).filter(Boolean);
    lastCycleSummary = clipField(summaryParts.join(' | '), 800);
  }

  const state: ExecutiveState = {
    branchId,
    checkpointId,
    contextHash,
    chairDecisions,
    acceptedProposals: acceptedProposals.slice(0, 6),
    arguments: argsWithStatus.slice(-24),
    risks: risks.slice(0, 12),
    lastCycleSummary
  };

  if (execStateCache.size >= EXEC_CACHE_MAX) {
    const oldest = execStateCache.keys().next().value;
    if (oldest !== undefined) execStateCache.delete(oldest);
  }
  execStateCache.set(cacheKey, state);
  return state;
}

export function formatExecutiveState(st: ExecutiveState): string {
  const lines: string[] = [];
  if (st.chairDecisions.length) {
    lines.push('Decisoes literais do Presidente:');
    for (const d of st.chairDecisions) lines.push(`- ${d}`);
  }
  if (st.acceptedProposals.length) {
    lines.push('Propostas vigentes:');
    for (const p of st.acceptedProposals) lines.push(`- ${p}`);
  }
  if (st.arguments.length) {
    lines.push('Argumentos registrados:');
    for (const a of st.arguments) lines.push(`- [${a.id}|${a.tipo}|${a.status}] ${a.texto}`);
  }
  if (st.risks.length) {
    lines.push('Riscos conhecidos:');
    for (const r of st.risks) lines.push(`- ${r}`);
  }
  if (st.lastCycleSummary) {
    lines.push(`Ultimo ciclo: ${st.lastCycleSummary}`);
  }
  return lines.join('\n');
}

function blindTurnText(t: Turn): string {
  if (t.structured && 'proposta' in t.structured) {
    const r1 = t.structured as EstruturaR1;
    const args = (r1.argumentos ?? []).map((a) => a.texto).join(' ');
    return `${r1.proposta ?? ''} ${args}`.trim();
  }
  if (t.structured && 'posicao_final' in t.structured) {
    return (t.structured as EstruturaRevisao).posicao_final ?? '';
  }
  return t.raw ?? '';
}

/** Calcula convergencia (0..1) entre pares de turnos ok na rodada cega. */
export function blindConvergenceScore(turns: Turn[]): number {
  const ok = turns.filter((t) => t.status === 'ok' && t.excludedFromContext !== true);
  if (ok.length < 2) return 0;
  const texts = ok.map(blindTurnText);
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      sum += similarity(texts[i], texts[j]);
      pairs++;
    }
  }
  if (!pairs) return 0;
  return Math.max(0, Math.min(1, sum / pairs));
}
