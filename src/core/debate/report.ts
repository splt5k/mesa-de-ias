import { PROVIDER_LABEL, type AuditReport, type EstruturaDebate, type EstruturaR1, type EstruturaRevisao, type Meeting, type Outcome, type ProviderId, type Turn } from '../../shared/types';
import { letterOf } from './anonymize';
import { normText, similarity } from './convergence';

export type EndCause = 'completo' | 'estagnacao' | 'limite_rodadas' | 'limite_tempo' | 'manual' | 'falha';

export interface ReportInput {
  meeting: Meeting;
  cycle: number;
  turns: Turn[];
  cause: EndCause;
  causeDetail: string;
  rounds: number;
  individualMode: boolean;
}

const who = (t: { label: string; provider: ProviderId }) => `${t.label} · ${PROVIDER_LABEL[t.provider]}`;

function latestBy<T extends Turn>(turns: T[], pred: (t: Turn) => boolean): T[] {
  const m = new Map<ProviderId, T>();
  for (const t of turns) if (pred(t) && t.status === 'ok' && t.structured) m.set(t.provider, t);
  return [...m.values()];
}

function dedupe<T extends { texto: string }>(xs: T[]): T[] {
  const kept: T[] = [];
  const norms: string[] = [];
  for (const x of xs) {
    const k = normText(x.texto);
    if (!k) continue;
    if (norms.some((n) => n === k || similarity(n, k) >= 0.48)) continue;
    norms.push(k);
    kept.push(x);
  }
  return kept;
}

/** Gera o Quadro Auditável deterministicamente a partir dos dados estruturados. */
export function buildReport(inp: ReportInput): AuditReport {
  const { turns, meeting } = inp;
  const r1 = latestBy(turns, (t) => t.kind === 'analise');
  const reviews = latestBy(turns, (t) => t.kind === 'revisao');
  const failures = turns.filter((t) => t.status !== 'ok' && t.status !== 'cancelado');
  const failedProviders = new Set(failures.map((f) => f.provider));
  const allUsed = [...new Map(turns.map((t) => [t.provider, who(t)])).values()];

  // --- riscos
  const riscos: { texto: string; origem: string }[] = [];
  for (const t of turns.filter((x) => x.status === 'ok' && x.structured)) {
    if (t.kind === 'analise') for (const r of (t.structured as EstruturaR1).riscos) riscos.push({ texto: r, origem: who(t) });
    if (t.kind === 'debate' || t.kind === 'advogado') for (const r of (t.structured as EstruturaDebate).novos_riscos) riscos.push({ texto: r, origem: `${who(t)}${t.kind === 'advogado' ? ' (Advogado do Diabo)' : ''}` });
  }

  // --- a verificar
  const ver: { texto: string; origem: string }[] = [];
  for (const t of turns.filter((x) => x.status === 'ok' && x.structured)) {
    if (t.kind === 'analise') {
      const s = t.structured as EstruturaR1;
      for (const d of s.duvidas) ver.push({ texto: d, origem: who(t) });
      for (const a of s.argumentos.filter((x) => x.tipo === 'hipotese')) ver.push({ texto: `Hipótese (${a.id}): ${a.texto}`, origem: who(t) });
    } else if (t.kind === 'debate' || t.kind === 'advogado') {
      for (const p of (t.structured as EstruturaDebate).pontos_sem_dados) ver.push({ texto: p, origem: who(t) });
      for (const i of (t.structured as EstruturaDebate).interacoes.filter((x) => x.tipo === 'pedido_evidencia')) ver.push({ texto: `Evidência pedida sobre ${i.alvo_argumento_id}: ${i.texto}`, origem: who(t) });
    } else {
      for (const p of (t.structured as EstruturaRevisao).incertezas) ver.push({ texto: p, origem: who(t) });
    }
  }

  // --- mudanças de posição
  const mudancas = reviews
    .filter((t) => (t.structured as EstruturaRevisao).mudou_de_opiniao)
    .map((t) => {
      const s = t.structured as EstruturaRevisao;
      return { participante: who(t), de: s.posicao_anterior_revisada, para: s.posicao_final, motivador: s.argumento_motivador_id, justificativa: s.justificativa };
    });

  // --- divergências
  const divergencias: { participante: string; texto: string }[] = [];
  for (const t of reviews) for (const d of (t.structured as EstruturaRevisao).divergencias_remanescentes) divergencias.push({ participante: who(t), texto: d });

  // --- consenso: p concorda com q se p.concorda_com_participantes cita o rótulo (ou letra) de q
  const agrees = (p: Turn, q: Turn) => (p.structured as EstruturaRevisao).concorda_com_participantes.some((c) => letterOf(c) === letterOf(q.label) && /participante/i.test(c));
  const consensos: AuditReport['consensos'] = [];
  const parciais: AuditReport['consensosParciais'] = [];
  let computed: Outcome = 'Divergência persistente';
  const anyDivergence = divergencias.length > 0;
  if (reviews.length >= 2) {
    const full = reviews.every((p) => reviews.filter((q) => q !== p).every((q) => agrees(p, q)));
    if (full && !anyDivergence) {
      computed = 'Consenso alcançado';
      const motiv = [...new Set(reviews.map((t) => (t.structured as EstruturaRevisao).argumento_motivador_id).filter(Boolean))];
      const facts = r1.flatMap((t) => (t.structured as EstruturaR1).argumentos.filter((a) => a.tipo === 'fato').map((a) => a.id));
      consensos.push({ texto: (reviews[0].structured as EstruturaRevisao).posicao_final, sustentadoPor: reviews.map(who), argumentos: [...new Set([...motiv, ...facts])] });
    } else {
      const done = new Set<string>();
      for (const p of reviews)
        for (const q of reviews) {
          if (p === q || done.has(`${q.label}|${p.label}`)) continue;
          if (agrees(p, q) && agrees(q, p)) {
            done.add(`${p.label}|${q.label}`);
            parciais.push({
              texto: (p.structured as EstruturaRevisao).posicao_final,
              concordam: [who(p), who(q)],
              divergem: reviews.filter((x) => x !== p && x !== q).map(who)
            });
          }
        }
      computed = parciais.length || reviews.some((p) => reviews.some((q) => p !== q && agrees(p, q))) ? 'Consenso parcial' : 'Divergência persistente';
      if (computed === 'Consenso parcial' && !parciais.length)
        parciais.push({ texto: (reviews[0].structured as EstruturaRevisao).posicao_final, concordam: reviews.filter((p) => reviews.some((q) => q !== p && agrees(p, q))).map(who), divergem: [] });
    }
  }

  // --- alertas
  const alertas: string[] = [];
  const hasFact = r1.some((t) => (t.structured as EstruturaR1).argumentos.some((a) => a.tipo === 'fato'));
  if (computed === 'Consenso alcançado') {
    alertas.push('Maioria/unanimidade numérica não prova correção: confira os pontos a verificar.');
    if (!hasFact) alertas.push('Convergência sem evidências independentes: nenhum participante apresentou argumento do tipo "fato".');
  }
  if (inp.individualMode) alertas.push('Análise individual + autocrítica: com apenas 1 participante ativo, o resultado NÃO é consenso multi-IA.');
  for (const t of turns) if (t.parseWarning && t.status === 'ok') alertas.push(`${who(t)} (${t.kind}${t.round ? ` r${t.round}` : ''}): ${t.parseWarning}`);
  for (const f of failedProviders) alertas.push(`Participante com falha: ${PROVIDER_LABEL[f]}. Resultados parciais preservados.`);

  // --- desfecho
  let outcome: Outcome = computed;
  if (inp.individualMode) outcome = 'Análise individual (sem consenso multi-IA)';
  else if (inp.cause === 'manual') outcome = 'Encerramento manual';
  else if (reviews.length < 2 && failedProviders.size) outcome = 'Falha de um ou mais participantes';
  else if ((inp.cause === 'limite_tempo' || inp.cause === 'limite_rodadas') && computed !== 'Consenso alcançado') outcome = 'Limite de execução atingido';

  const proximas: string[] = [];
  for (const d of divergencias.slice(0, 5)) proximas.push(`Resolver divergência (${d.participante}): ${d.texto}`);
  for (const v of dedupe(ver).slice(0, 5)) proximas.push(`Verificar: ${v.texto}`);

  return {
    cycle: inp.cycle,
    outcome,
    closeReason: inp.causeDetail,
    participantsUsed: allUsed,
    consensos,
    consensosParciais: parciais,
    divergencias,
    mudancasDePosicao: mudancas,
    riscos: dedupe(riscos),
    verificarExternamente: dedupe(ver),
    alertas,
    falhas: failures.map((f) => ({ participante: who(f), erro: f.error })),
    rodadasExecutadas: inp.rounds,
    proximasAcoes: proximas
  };
}

export function stateForOutcome(outcome: Outcome, hasFailures: boolean): Meeting['state'] {
  if (outcome === 'Encerramento manual') return 'Encerrada manualmente';
  if (outcome === 'Limite de execução atingido') return 'Encerrada por limite';
  if (outcome === 'Falha de um ou mais participantes' || (hasFailures && outcome !== 'Consenso alcançado')) return 'Encerrada com falha parcial';
  return 'Concluída';
}

export function reportToMarkdown(meeting: Meeting, r: AuditReport, narrative: { by: string; text: string } | null, log?: { at: string; event: string; proposedBy: string; resource: string; detail: string; status: string }[]): string {
  const L: string[] = [];
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`) : ['- _nenhum_']);
  L.push(`# ${meeting.name} — Ciclo ${r.cycle}`, '', `**Assunto:** ${meeting.subject || '—'}`, `**Desfecho:** ${r.outcome}`, `**Motivo do encerramento:** ${r.closeReason}`, `**Rodadas de réplica executadas:** ${r.rodadasExecutadas}`, `**Participantes:** ${r.participantsUsed.join('; ') || '—'}`, '');
  if (r.alertas.length) L.push('## Alertas', ...list(r.alertas), '');
  L.push('## Consensos sustentados');
  L.push(...(r.consensos.length ? r.consensos.map((c) => `- ${c.texto}\n  - Sustentado por: ${c.sustentadoPor.join(', ')}\n  - Argumentos de apoio: ${c.argumentos.join(', ') || '—'}`) : ['- _nenhum_']), '');
  L.push('## Consensos parciais', ...(r.consensosParciais.length ? r.consensosParciais.map((c) => `- ${c.texto}\n  - Concordam: ${c.concordam.join(', ')}\n  - Divergem: ${c.divergem.join(', ') || '—'}`) : ['- _nenhum_']), '');
  L.push('## Divergências persistentes', ...list(r.divergencias.map((d) => `${d.participante}: ${d.texto}`)), '');
  L.push('## Mudanças de posição', ...(r.mudancasDePosicao.length ? r.mudancasDePosicao.map((m) => `- ${m.participante}: "${m.de}" → "${m.para}" (argumento ${m.motivador || '—'}) — ${m.justificativa}`) : ['- _nenhuma_']), '');
  L.push('## Riscos levantados', ...list(r.riscos.map((x) => `${x.texto} _(${x.origem})_`)), '');
  L.push('## Pontos que exigem verificação externa', ...list(r.verificarExternamente.map((x) => `${x.texto} _(${x.origem})_`)), '');
  L.push('## Próximas ações sugeridas', ...list(r.proximasAcoes), '');
  if (r.falhas.length) L.push('## Falhas de participantes', ...list(r.falhas.map((f) => `${f.participante}: ${f.erro}`)), '');
  if (narrative) L.push(`## Síntese narrativa`, `> Síntese narrativa gerada por ${narrative.by} — confira o quadro auditável.`, '', narrative.text, '');
  if (log?.length) L.push('## Log de mudanças', ...log.map((e) => `- ${e.at} · ${e.event} · ${e.proposedBy} · ${e.resource} · ${e.status} — ${e.detail}`), '');
  return L.join('\n');
}
