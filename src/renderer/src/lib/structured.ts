import type { AcaoProposta, Estrutura, EstruturaDebate, EstruturaR1, EstruturaRevisao } from './types';

export const isR1 = (e: Estrutura): e is EstruturaR1 => 'proposta' in e;
export const isDebate = (e: Estrutura): e is EstruturaDebate => 'interacoes' in e;
export const isRevisao = (e: Estrutura): e is EstruturaRevisao => 'posicao_final' in e;

export const TIPO_ARG = { fato: 'Fato', hipotese: 'Hipótese', opiniao: 'Opinião' } as const;
export const TIPO_INTERACAO = {
  questionamento: 'Questionamento', contradicao: 'Contradição', pedido_evidencia: 'Pedido de evidência',
  alternativa: 'Alternativa', correcao: 'Correção', defesa: 'Defesa', critica_advogado_diabo: 'Crítica do Advogado do Diabo'
} as const;
export const TIPO_ACAO = {
  criar_arquivo: 'Criar arquivo', editar_arquivo: 'Editar arquivo', mover_arquivo: 'Mover arquivo',
  remover_arquivo: 'Remover arquivo', executar_ssh: 'Executar via SSH', acao_web: 'Ação na web'
} as const;

export function acaoResumo(a: AcaoProposta): string {
  switch (a.tipo) {
    case 'mover_arquivo': return `${a.caminho} → ${a.destino}`;
    case 'executar_ssh': return a.comando;
    case 'acao_web': return `${a.acao_web} ${a.url || a.seletor}`.trim();
    default: return a.caminho;
  }
}

const list = (title: string, items: string[]): string => (items.length ? `\n### ${title}\n${items.map((i) => `- ${i}`).join('\n')}\n` : '');

export function structuredToMarkdown(e: Estrutura): string {
  if (isR1(e)) {
    return [
      `### Interpretação\n${e.interpretacao}`,
      `\n### Proposta\n${e.proposta}`,
      e.argumentos.length ? `\n### Argumentos\n${e.argumentos.map((a) => `- [${a.id}] (${TIPO_ARG[a.tipo]}) ${a.texto}`).join('\n')}\n` : '',
      list('Premissas', e.premissas), list('Riscos', e.riscos), list('Dúvidas', e.duvidas),
      list('Ações propostas', e.acoes_propostas.map((a) => `${TIPO_ACAO[a.tipo]}: ${acaoResumo(a)}`))
    ].join('\n').trim();
  }
  if (isDebate(e)) {
    return [
      e.interacoes.length ? `### Interações\n${e.interacoes.map((i) => `- [${i.alvo_argumento_id}] (${TIPO_INTERACAO[i.tipo]}) ${i.texto}`).join('\n')}\n` : '',
      list('Novos riscos', e.novos_riscos), list('Pontos sem dados', e.pontos_sem_dados),
      e.trouxe_argumento_novo ? '' : '\n_Sem argumento novo nesta rodada._',
      list('Ações propostas', e.acoes_propostas.map((a) => `${TIPO_ACAO[a.tipo]}: ${acaoResumo(a)}`))
    ].join('\n').trim();
  }
  return [
    `### Posição final\n${e.posicao_final}`,
    `\n${e.mudou_de_opiniao ? `**Mudou de opinião.** Posição anterior revisada: ${e.posicao_anterior_revisada} (argumento motivador: ${e.argumento_motivador_id})` : '**Manteve a posição.**'}`,
    `\n### Justificativa\n${e.justificativa}`,
    list('Concorda com', e.concorda_com_participantes), list('Divergências remanescentes', e.divergencias_remanescentes),
    list('Incertezas', e.incertezas),
    list('Ações propostas', e.acoes_propostas.map((a) => `${TIPO_ACAO[a.tipo]}: ${acaoResumo(a)}`))
  ].join('\n').trim();
}

export interface ProgressiveVerdict {
  hasSections: boolean;
  verdict: string;
  command: string;
  verification: string;
  details: string;
}

type VerdictSectionKey = 'verdict' | 'command' | 'verification' | 'details';

function matchVerdictSection(line: string): VerdictSectionKey | null {
  const m = line.match(/^\s{0,3}#{1,3}\s+(.+?)\s*$/);
  if (!m) return null;
  const normalized = m[1]
    .replace(/[*_`:]+/g, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (normalized === 'veredito') return 'verdict';
  if (normalized === 'comando') return 'command';
  if (normalized === 'verificacao') return 'verification';
  if (normalized === 'detalhes') return 'details';
  return null;
}

export function parseProgressiveVerdict(markdown: string): ProgressiveVerdict {
  const lines = markdown.split(/\r?\n/);
  const buckets: Record<VerdictSectionKey, string[]> = {
    verdict: [],
    command: [],
    verification: [],
    details: []
  };
  const preamble: string[] = [];
  let current: VerdictSectionKey | null = null;
  let hasSections = false;
  let inFence = false;

  for (const line of lines) {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
    }
    if (!inFence) {
      const section = matchVerdictSection(line);
      if (section) {
        current = section;
        hasSections = true;
        continue;
      }
    }
    if (current) {
      buckets[current].push(line);
    } else {
      preamble.push(line);
    }
  }

  if (!hasSections) {
    return {
      hasSections: false,
      verdict: '',
      command: '',
      verification: '',
      details: markdown.trim()
    };
  }

  const preambleText = preamble.join('\n').trim();
  const detailsText = buckets.details.join('\n').trim();
  const details = preambleText
    ? (detailsText ? `${preambleText}\n\n${detailsText}` : preambleText)
    : detailsText;

  return {
    hasSections: true,
    verdict: buckets.verdict.join('\n').trim(),
    command: buckets.command.join('\n').trim(),
    verification: buckets.verification.join('\n').trim(),
    details
  };
}
