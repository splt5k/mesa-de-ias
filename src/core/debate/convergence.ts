import type { EstruturaDebate, Turn } from '../../shared/types';

export const normText = (t: string): string =>
  t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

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
  if (repeated) return { progress: false, reason: 'Similaridade textual ≥ 85% com a rodada anterior (repetição).', newRisks, emptyAgreements: empty };
  if (!claimed && newRisks.length === 0) return { progress: false, reason: 'Nenhum participante trouxe argumento novo nem novos riscos.', newRisks, emptyAgreements: empty };
  return { progress: true, reason: 'Houve argumento novo ou novos riscos.', newRisks, emptyAgreements: empty };
}
