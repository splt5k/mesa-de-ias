import type { Estrutura, StageKind, Turn } from '../../shared/types';
import { formatHint } from './schemas';

export interface PromptInput {
  kind: StageKind;
  label: string; // "Participante A"
  letter: string;
  allLabels: string[];
  cycle: number;
  round: number;
  pauta: string;
  directives: string[];
  contextText: string; // contexto completo (rodada 1) ou resumo de referência + deltas
  contextNotes: string[];
  /** turns dos outros participantes (anonimizados) a mostrar */
  others: Turn[];
  /** turns anteriores do próprio participante */
  own: Turn[];
  actions: boolean;
  resourcesDigest: string;
  actionsDigest: string;
  individual: boolean;
}

const COMMON = `Você participa de uma MESA DE DELIBERAÇÃO TÉCNICA com outros participantes independentes, coordenada por um Presidente humano que tem a palavra final.
Regras absolutas:
- NÃO use ferramentas, NÃO leia/escreva arquivos, NÃO execute comandos. Raciocine apenas com o material fornecido aqui.
- Responda em português do Brasil.
- Seja específico e verificável; diferencie fato, hipótese e opinião. Não concorde só por concordar.
- Responda SOMENTE com um único objeto JSON válido (sem texto antes/depois, sem markdown) no formato indicado.`;

const ACTIONS_RULE = `
Ações: o modo atual permite PROPOR ações concretas em "acoes_propostas" (criar/editar/mover/remover arquivo dentro do workspace compartilhado, comando SSH, ação web). Nada é executado sem aprovação do Presidente. Em "editar_arquivo" e "criar_arquivo" informe o conteúdo COMPLETO final. Se não houver ação a propor, use lista vazia.`;

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…[cortado]' : s);

function show(t: Turn): string {
  const body: Estrutura | string = t.structured ?? short(t.raw, 6000);
  const { acoes_propostas: _a, ...rest } = (typeof body === 'string' ? { texto: body } : body) as Record<string, unknown>;
  void _a;
  return JSON.stringify(rest);
}

function blockOthers(others: Turn[], title: string): string {
  if (!others.length) return '';
  return `\n=== ${title} ===\n` + others.map((t) => `[${t.label}${t.kind === 'advogado' ? ' — no papel de Advogado do Diabo' : ''}]\n${show(t)}`).join('\n\n') + '\n';
}

export function buildPrompt(p: PromptInput): string {
  const parts: string[] = [COMMON + (p.actions ? ACTIONS_RULE : '')];
  parts.push(`\nVocê é o **${p.label}**. Os demais são identificados apenas como ${p.allLabels.filter((l) => l !== p.label).join(', ') || '(nenhum)'}. Ao se referir a argumentos de outros, use os ids (ex.: B2). Seus próprios argumentos devem usar ids ${p.letter}1, ${p.letter}2…`);
  parts.push(`\n=== PAUTA (ciclo ${p.cycle}) ===\n${p.pauta}`);
  if (p.directives.length) parts.push(`\n=== DIRETRIZ DO PRESIDENTE DA MESA (prioridade máxima) ===\n${p.directives.join('\n---\n')}`);
  if (p.contextText.trim() || p.contextNotes.length) parts.push(`\n=== CONTEXTO AUTORIZADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
  if (p.resourcesDigest.trim()) parts.push(`\n=== RECURSOS COMPARTILHADOS (estado atual) ===\n${p.resourcesDigest}`);
  if (p.actionsDigest.trim()) parts.push(`\n=== RESULTADO DAS AÇÕES JÁ DECIDIDAS PELO PRESIDENTE ===\n${p.actionsDigest}`);

  if (p.kind === 'analise') {
    parts.push(`\n=== SUA TAREFA — ETAPA 1: ANÁLISE INDEPENDENTE (rodada cega) ===\nAnalise o problema sozinho; você NÃO verá as respostas dos outros agora. Interprete o pedido, proponha uma solução, liste argumentos (tipo fato|hipotese|opiniao), premissas, riscos e dúvidas.`);
  } else if (p.kind === 'debate') {
    parts.push(blockOthers(p.others, 'RESPOSTAS DOS OUTROS PARTICIPANTES (anonimizadas)'));
    if (p.own.length) parts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${p.own.map(show).join('\n')}`);
    parts.push(`\n=== SUA TAREFA — ETAPA 3: DEBATE E RÉPLICA (rodada ${p.round}) ===\nQuestione premissas, aponte contradições, peça evidências, corrija erros (inclusive os seus) e apresente alternativas. CADA interação deve referenciar um argumento específico (alvo_argumento_id). Concordâncias vazias ("concordo") não contam como avanço: só concorde com argumento novo. Marque trouxe_argumento_novo=true apenas se trouxe algo realmente novo nesta rodada.`);
  } else if (p.kind === 'advogado') {
    parts.push(blockOthers(p.others, p.individual ? 'SUA ANÁLISE (autocrítica)' : 'ESTADO ATUAL DO DEBATE (anonimizado)'));
    parts.push(`\n=== SUA TAREFA — ETAPA 4: ADVOGADO DO DIABO (obrigatório nesta rodada) ===\nVocê é o crítico da proposta dominante${p.individual ? ' (a sua própria — faça autocrítica rigorosa)' : ''}. Examine: premissas não comprovadas, riscos técnicos/operacionais, segurança/privacidade, custos/dependências, escalabilidade/desempenho, casos extremos e alternativas ignoradas. O objetivo é testar a robustez, NÃO discordar por teatro: se algo resistir à crítica, diga. Use tipo "critica_advogado_diabo" nas interações.`);
  } else {
    parts.push(blockOthers(p.others, 'DEBATE COMPLETO (anonimizado, inclui críticas do Advogado do Diabo)'));
    if (p.own.length) parts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${p.own.map(show).join('\n')}`);
    parts.push(`\n=== SUA TAREFA — ETAPA 5: REVISÃO INDEPENDENTE ===\nReavalie sua posição após o debate e a crítica. Se mudou de opinião, informe a posição anterior e o argumento_motivador_id (id de argumento de qualquer participante) que justificou a mudança; se manteve, justifique. Liste em concorda_com_participantes os rótulos exatos (ex.: "Participante B") de quem sustenta a MESMA posição final que a sua, e em divergencias_remanescentes o que ainda separa vocês.`);
  }
  parts.push(`\n=== FORMATO DE SAÍDA (JSON) ===\n${formatHint(p.kind, p.actions)}`);
  return parts.join('\n');
}

export const REPAIR_PROMPT = (errors: string[], kind: StageKind, actions: boolean) =>
  `Sua resposta anterior não seguiu o formato exigido (${errors.join('; ')}). Reenvie SOMENTE o objeto JSON corrigido, com os mesmos conteúdos, neste formato:\n${formatHint(kind, actions)}\n\nSua resposta anterior:\n`;

export function narrativePrompt(reportJson: string): string {
  return `${COMMON.split('\n- Responda SOMENTE')[0]}\n\nVocê é o RELATOR. Com base EXCLUSIVAMENTE no quadro auditável abaixo (gerado deterministicamente pelo aplicativo), redija em português uma síntese narrativa curta (máx. 400 palavras) para o Presidente da Mesa: o que foi decidido, onde há divergência, riscos e o que verificar. Não invente fatos nem altere o quadro. Responda em texto/markdown (não JSON).\n\nQUADRO:\n${reportJson}`;
}

export function chatPrompt(p: { pauta: string; contextText: string; contextNotes: string[]; resourcesDigest: string; history: string; roundReplies?: string }): string {
  const parts: string[] = [
    `Você é um assistente em uma sala com outras IAs respondendo ao usuário.\nRegras:\n- NÃO tente executar ferramentas locais nem comandos por conta própria. Use diretamente os dados fornecidos em CONTEXTO ANEXADO e RECURSOS COMPARTILHADOS (que já trazem em tempo real a página aberta no navegador integrado, a saída do terminal SSH conectado e os arquivos do workspace).\n- Responda em português do Brasil, em texto/markdown natural, direto e conciso (sem JSON, sem burocracia).\n- Se a mensagem for apenas uma saudação (ex.: "oi", "boa noite"), apenas cumprimente de volta de forma breve e pergunte como pode ajudar.\n- Se já houver respostas de outras IAs para esta mesma mensagem abaixo, NÃO repita o que já disseram: complemente, corrija, traga outro ângulo ou concorde de forma breve acrescentando valor.`
  ];
  if (p.history.trim()) parts.push(`\n=== HISTÓRICO RECENTE DA CONVERSA ===\n${p.history}`);
  if (p.contextText.trim() || p.contextNotes.length) parts.push(`\n=== CONTEXTO ANEXADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
  if (p.resourcesDigest.trim()) parts.push(`\n=== RECURSOS COMPARTILHADOS ===\n${p.resourcesDigest}`);
  parts.push(`\n=== MENSAGEM DO USUÁRIO ===\n${p.pauta}`);
  if (p.roundReplies?.trim()) parts.push(`\n=== RESPOSTAS DAS OUTRAS IAS NESTA RODADA ===\n${p.roundReplies}`);
  return parts.join('\n');
}
