import { createHash } from 'node:crypto';
import type { Estrutura, PromptBlockMetric, PromptBreakdown, StageKind, Turn } from '../../shared/types';
import { buildParticipantDigest } from './anonymize';
import { formatHint } from './schemas';

export interface PromptInput {
  kind: StageKind;
  label: string; // "Participante A"
  letter: string;
  allLabels: string[];
  cycle: number;
  round: number;
  subject?: string;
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
  history?: string;
  individual: boolean;
  manifest?: string;
  executiveState?: string;
  sessionResumedClean?: boolean;
  disablePrefixReorder?: boolean;
  useDigest?: boolean;
}

const COMMON = `Você participa de uma MESA DE DELIBERAÇÃO TÉCNICA com outros especialistas independentes, coordenada por um Presidente humano.
LEI ABSOLUTA DA MESA (inviolável):
- TODO DEBATE EXISTE PARA ENTREGAR SOLUÇÕES CONCRETAS E CONCLUSÕES - NUNCA QUESTIONAMENTOS.
- PROIBIDO devolver perguntas, enquetes, "depende", "precisa confirmar" ou "falta informação" para o Presidente. Se faltar algum detalhe, ASSUMA o cenário mais inteligente/provável com base no contexto, DECIDA pela melhor opção (ou apresente o plano pronto já cobrindo o caso principal e a alternativa) e ENTREGUE O RESULTADO COMPLETO PRONTO PARA EXECUTAR.
- Deixe os campos "duvidas", "pontos_sem_dados" e "incertezas" VAZIOS ([]) - transforme qualquer lacuna em uma decisão prática assumida ou recomendação direta.
- NÃO use ferramentas, NÃO leia/escreva arquivos, NÃO execute comandos. Raciocine apenas com o material fornecido aqui.
- Responda em português do Brasil, de forma objetiva, direta e resolutiva. Não concorde só por concordar, mas não crie divergência artificial por detalhes menores.
- Responda SOMENTE com um único objeto JSON válido (sem texto antes/depois, sem markdown) no formato indicado.`;

const ACTIONS_RULE = `
Ações: o modo atual permite PROPOR ações concretas em "acoes_propostas" (criar/editar/mover/remover arquivo dentro do workspace compartilhado, comando SSH, ação web). Nada é executado sem aprovação do Presidente. Em "editar_arquivo" e "criar_arquivo" informe o conteúdo COMPLETO final. Se não houver ação a propor, use lista vazia.`;

const CHAT_STATIC_RULES = `Você é um especialista resolutivo em uma sala com outras IAs respondendo ao usuário.
Regras:
- NÃO tente executar ferramentas locais nem comandos por conta própria. Use diretamente os dados fornecidos em CONTEXTO ANEXADO e RECURSOS COMPARTILHADOS.
- Responda em português do Brasil, em markdown limpo, direto e objetivo (sem JSON, sem burocracia).
- Siga o fluxo interno: Diagnostico -> Hipotese -> Correcao -> Verificacao.
- Estruture a resposta sempre com estes cabeçalhos exatos, nesta ordem (para preservar a ação principal mesmo em corte):
## Veredito
## Comando
## Verificacao
## Detalhes
- SEJA RESOLUTIVO: entregue sempre uma resposta prática, decisão ou solução pronta - evite devolver listas de perguntas ao usuário.
- Se a mensagem for apenas uma saudação curta, responda de forma breve em ## Veredito e omita conteúdo desnecessário nas outras seções.
- Se já houver respostas de outras IAs para esta mesma mensagem abaixo, NÃO repita o que já disseram: complemente, corrija, traga outro ângulo ou concorde de forma breve acrescentando valor.`;

const DUPLO_STATIC_RULES = `Você é um REVISOR DE RISCO técnico fazendo uma validação cirúrgica de segunda opinião.
Regras:
- NÃO use ferramentas nem execute comandos.
- Avalie SOMENTE os comandos, patches ou ações de alto risco propostos.
- Aponte apenas falhas concretas, perda de dados, permissões inseguras ou erros operacionais e entregue a correção segura pronta.
- Responda em português do Brasil, markdown curto e direto, usando exatamente:
## Veredito
## Comando
## Verificacao
## Detalhes`;

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '...[cortado]' : s);

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function prefixHashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function metricOf(text: string): PromptBlockMetric {
  if (!text) return { bytes: 0, estimatedTokens: 0 };
  return {
    bytes: Buffer.byteLength(text, 'utf8'),
    estimatedTokens: estimateTokens(text)
  };
}

/**
 * Camada 1: prefixo estatico identico byte a byte entre participantes e ciclos.
 * Nao inclui rotulo, numero de ciclo, rodada, assunto ou pauta.
 */
export function staticPrefix(kind: StageKind, actions: boolean): string {
  if (kind === 'chat') return CHAT_STATIC_RULES;
  if (kind === 'duplo') return DUPLO_STATIC_RULES;

  const base = COMMON + (actions ? ACTIONS_RULE : '');
  let stageRules = '';
  if (kind === 'analise') {
    stageRules = 'Instrução fixa do estágio: analise o problema de forma independente, sem ver respostas alheias. Entregue em "proposta" uma solução completa, prática e pronta para execução. Deixe "duvidas" vazio ([]) e limite "riscos" a no máximo 2 riscos críticos com mitigação.';
  } else if (kind === 'debate') {
    stageRules = 'Instrução fixa do estágio: foque em convergir e melhorar a solução prática. Corrija erros reais, elimine pontos fracos e proponha melhorias concretas referenciando alvo_argumento_id. Deixe pontos_sem_dados vazio ([]) e limite novos_riscos a no máximo 2 itens inéditos com solução. Marque trouxe_argumento_novo=true apenas se trouxe melhoria ou correção decisiva.';
  } else if (kind === 'advogado') {
    stageRules = 'Instrução fixa do estágio: atue como crítico construtivo da proposta dominante. Aponte apenas falhas graves reais e já entregue a correção/mitigação prática para cada uma. Use tipo "critica_advogado_diabo", deixe pontos_sem_dados vazio ([]) e limite novos_riscos a no máximo 2 itens.';
  } else {
    stageRules = 'Instrução fixa do estágio: entregue em "posicao_final" a solução final fechada, completa e pronta para executar (zero perguntas ao Presidente). Se mudou de opinião, informe posicao_anterior_revisada e argumento_motivador_id. Em concorda_com_participantes liste os rótulos exatos de quem chegou à mesma direção prática que você. Deixe divergencias_remanescentes vazio se a solução prática for compatível, e deixe incertezas vazio ([]).';
  }
  return `${base}\n\n${stageRules}\n\n=== FORMATO DE SAÍDA (JSON) ===\n${formatHint(kind, actions)}`;
}

function show(t: Turn): string {
  const body: Estrutura | string = t.structured ?? short(t.raw, 800);
  const { acoes_propostas: _a, ...rest } = (typeof body === 'string' ? { texto: body } : body) as Record<string, unknown>;
  void _a;
  return JSON.stringify(rest);
}

function blockOthersCompact(others: Turn[], title: string, useDigest: boolean): string {
  if (!others.length) return '';
  if (useDigest) {
    const digest = buildParticipantDigest(others, { maxArgChars: 300, maxPropChars: 800 });
    return digest ? `\n=== ${title} ===\n${digest}\n` : '';
  }
  return `\n=== ${title} ===\n` + others.map((t) => `[${t.label}${t.kind === 'advogado' ? ' - no papel de Advogado do Diabo' : ''}]\n${show(t)}`).join('\n\n') + '\n';
}

function stageTaskHeader(p: PromptInput): string {
  if (p.kind === 'analise') {
    return `\n=== SUA TAREFA - ETAPA 1: ANÁLISE INDEPENDENTE (rodada cega) ===\nAnalise o problema sozinho; você NÃO verá as respostas dos outros agora.`;
  }
  if (p.kind === 'debate') {
    return `\n=== SUA TAREFA - ETAPA 3: DEBATE E RÉPLICA (rodada ${p.round}) ===\nAnalise o digest acima e responda às interações de forma objetiva e resolutiva.`;
  }
  if (p.kind === 'advogado') {
    return `\n=== SUA TAREFA - ETAPA 4: ADVOGADO DO DIABO (obrigatório nesta rodada) ===\n${p.individual ? 'Faça autocrítica rigorosa da sua própria análise.' : 'Critique construtivamente a proposta dominante com correções práticas.'}`;
  }
  return `\n=== SUA TAREFA - ETAPA 5: REVISÃO INDEPENDENTE E VEREDITO ===\nEntregue a solução final consolidada e fechada.`;
}

function buildBreakdown(
  rules: string,
  manifest: string,
  executiveState: string,
  history: string,
  deltaDigest: string,
  question: string,
  totalPrompt: string
): PromptBreakdown {
  const mRules = metricOf(rules);
  const mManifest = metricOf(manifest);
  const mExec = metricOf(executiveState);
  const mHistory = metricOf(history);
  const mDelta = metricOf(deltaDigest);
  const mQuestion = metricOf(question);
  return {
    rules: mRules,
    manifest: mManifest,
    executiveState: mExec,
    history: mHistory,
    deltaDigest: mDelta,
    question: mQuestion,
    totalBytes: Buffer.byteLength(totalPrompt, 'utf8'),
    totalEstimatedTokens: estimateTokens(totalPrompt),
    prefixHash: prefixHashOf(rules)
  };
}

export function buildPromptInstrumented(p: PromptInput): { prompt: string; breakdown: PromptBreakdown } {
  const useDigest = p.useDigest !== false;
  const layer1 = staticPrefix(p.kind, p.actions);

  // Camada 2: Executive State deterministico (ou fallback history)
  let execText = '';
  let histText = '';
  if (p.executiveState?.trim()) {
    execText = `\n=== ESTADO EXECUTIVO ===\n${p.executiveState.trim()}`;
  } else if (p.history?.trim()) {
    histText = `\n=== HISTÓRICO DE CICLOS ANTERIORES (não repita perguntas já respondidas nem contradiga o que o Presidente já definiu) ===\n${p.history.trim()}`;
  }
  const layer2 = [execText, histText].filter(Boolean).join('\n');

  // Camada 3: Manifesto / Contexto / Delta & Digest
  const manifestParts: string[] = [];
  const resumedClean = p.sessionResumedClean === true;
  if (resumedClean) {
    if (p.contextText.trim() || p.contextNotes.length) {
      manifestParts.push(`\n=== DELTA DE CONTEXTO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
    }
  } else {
    if (p.manifest?.trim()) {
      manifestParts.push(`\n=== MANIFESTO DO WORKSPACE ===\n${p.manifest.trim()}`);
    }
    if (p.contextText.trim() || p.contextNotes.length) {
      manifestParts.push(`\n=== CONTEXTO AUTORIZADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
    }
  }
  const manifestBlock = manifestParts.join('\n');

  const deltaParts: string[] = [];
  if (p.resourcesDigest.trim()) deltaParts.push(`\n=== RECURSOS COMPARTILHADOS (estado atual) ===\n${p.resourcesDigest}`);
  if (p.actionsDigest.trim()) deltaParts.push(`\n=== RESULTADO DAS AÇÕES JÁ DECIDIDAS PELO PRESIDENTE ===\n${p.actionsDigest}`);
  if (p.kind === 'debate') {
    const othersTxt = blockOthersCompact(p.others, 'RESPOSTAS DOS OUTROS PARTICIPANTES (anonimizadas)', useDigest);
    if (othersTxt) deltaParts.push(othersTxt);
    if (p.own.length) {
      const ownTxt = useDigest ? buildParticipantDigest(p.own, { maxArgChars: 300, maxPropChars: 800 }) : p.own.map(show).join('\n');
      if (ownTxt) deltaParts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${ownTxt}`);
    }
  } else if (p.kind === 'advogado') {
    const othersTxt = blockOthersCompact(p.others, p.individual ? 'SUA ANÁLISE (autocrítica)' : 'ESTADO ATUAL DO DEBATE (anonimizado)', useDigest);
    if (othersTxt) deltaParts.push(othersTxt);
  } else if (p.kind === 'revisao') {
    const othersTxt = blockOthersCompact(p.others, 'DEBATE COMPLETO (anonimizado, inclui críticas do Advogado do Diabo)', useDigest);
    if (othersTxt) deltaParts.push(othersTxt);
    if (p.own.length) {
      const ownTxt = useDigest ? buildParticipantDigest(p.own, { maxArgChars: 300, maxPropChars: 800 }) : p.own.map(show).join('\n');
      if (ownTxt) deltaParts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${ownTxt}`);
    }
  }
  const deltaBlock = deltaParts.join('\n');

  // Camada 4: Identidade, pauta e pergunta atual
  const qParts: string[] = [];
  qParts.push(`\nVocê é o **${p.label}**. Os demais são identificados apenas como ${p.allLabels.filter((l) => l !== p.label).join(', ') || '(nenhum)'}. Ao se referir a argumentos de outros, use os ids (ex.: B2). Seus próprios argumentos devem usar ids ${p.letter}1, ${p.letter}2...`);
  if (p.subject?.trim()) qParts.push(`\n=== ASSUNTO / OBJETIVO DA REUNIÃO ===\n${p.subject.trim()}`);
  qParts.push(`\n=== PAUTA (ciclo ${p.cycle}) ===\n${p.pauta}`);
  if (p.directives.length) qParts.push(`\n=== DIRETRIZ DO PRESIDENTE DA MESA (prioridade máxima) ===\n${p.directives.join('\n---\n')}`);
  qParts.push(stageTaskHeader(p));
  const layer4 = qParts.join('\n');

  const prompt = p.disablePrefixReorder
    ? [COMMON + (p.actions ? ACTIONS_RULE : ''), layer4, layer2, manifestBlock, deltaBlock, `\n=== FORMATO DE SAÍDA (JSON) ===\n${formatHint(p.kind, p.actions)}`].filter(Boolean).join('\n')
    : [layer1, layer2, manifestBlock, deltaBlock, layer4].filter(Boolean).join('\n');

  return {
    prompt,
    breakdown: buildBreakdown(layer1, manifestBlock, execText, histText, deltaBlock, layer4, prompt)
  };
}

export function buildPrompt(p: PromptInput): string {
  return buildPromptInstrumented(p).prompt;
}

export const REPAIR_PROMPT = (errors: string[], kind: StageKind, actions: boolean) =>
  `Sua resposta anterior não seguiu o formato exigido (${errors.join('; ')}). Reenvie SOMENTE o objeto JSON corrigido, com os mesmos conteúdos, neste formato:\n${formatHint(kind, actions)}\n\nSua resposta anterior:\n`;

export function narrativePrompt(reportJson: string, pauta = ''): string {
  const pautaBlock = pauta.trim() ? `\n=== PEDIDO ORIGINAL DO PRESIDENTE (entregue EXATAMENTE o formato e todos os itens solicitados aqui) ===\n${pauta}\n` : '';
  return `Você é o RELATOR EXECUTIVO da Mesa de IAs.
LEI ABSOLUTA: ENTREGUE A SOLUÇÃO FINAL COMPLETA E FECHADA - ZERO PERGUNTAS, ZERO QUESTIONAMENTOS, ZERO "DEPENDE".

Regras obrigatórias:
- Responda em português do Brasil (Markdown limpo, sem JSON, sem enrolação).
- ATENDA 100% AO QUE FOI PEDIDO NA PAUTA: se o Presidente pediu uma tabela, blocos numerados, lista com códigos/descrições/anexos, estratégia passo a passo ou código, ENTREGUE COMPLETO e pronto para uso imediato.
- PROIBIDO criar seções de "O que confirmar", "Dúvidas" ou devolver perguntas ao Presidente. Se houver algum ponto variável, já entregue a decisão recomendada pronta (ex.: "Recomendação padrão: X; caso Y, aplique Z").
- Feche com no máximo 3 bullets curtos de "Cuidados na execução" (1 linha cada, sempre com ação prática - nunca dúvida).
${pautaBlock}
=== QUADRO DO DEBATE ===
${reportJson}`;
}

export interface ChatPromptInput {
  subject?: string;
  pauta: string;
  contextText: string;
  contextNotes: string[];
  manifest?: string;
  executiveState?: string;
  resourcesDigest: string;
  history: string;
  roundReplies?: string;
}

export function chatPromptInstrumented(p: ChatPromptInput): { prompt: string; breakdown: PromptBreakdown } {
  const rules = staticPrefix('chat', false);
  const execText = p.executiveState?.trim() ? `\n=== ESTADO EXECUTIVO ===\n${p.executiveState.trim()}` : '';
  const histText = p.history.trim() ? `\n=== HISTÓRICO RECENTE DA CONVERSA ===\n${p.history}` : '';

  const manifestParts: string[] = [];
  if (p.manifest?.trim()) manifestParts.push(`\n=== MANIFESTO DO WORKSPACE ===\n${p.manifest.trim()}`);
  if (p.contextText.trim() || p.contextNotes.length) {
    manifestParts.push(`\n=== CONTEXTO ANEXADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
  }
  const manifestBlock = manifestParts.join('\n');

  const deltaParts: string[] = [];
  if (p.resourcesDigest.trim()) deltaParts.push(`\n=== RECURSOS COMPARTILHADOS ===\n${p.resourcesDigest}`);
  if (p.roundReplies?.trim()) deltaParts.push(`\n=== RESPOSTAS DAS OUTRAS IAS NESTA RODADA ===\n${p.roundReplies}`);
  const deltaBlock = deltaParts.join('\n');

  const qParts: string[] = [];
  if (p.subject?.trim()) qParts.push(`\n=== ASSUNTO / OBJETIVO DA REUNIÃO ===\n${p.subject.trim()}`);
  qParts.push(`\n=== MENSAGEM DO USUÁRIO ===\n${p.pauta}`);
  const questionBlock = qParts.join('\n');

  const prompt = [rules, execText, histText, manifestBlock, deltaBlock, questionBlock].filter(Boolean).join('\n');
  return {
    prompt,
    breakdown: buildBreakdown(rules, manifestBlock, execText, histText, deltaBlock, questionBlock, prompt)
  };
}

export function chatPrompt(p: ChatPromptInput): string {
  return chatPromptInstrumented(p).prompt;
}

export function duploReviewPrompt(p: {
  originalQuestion: string;
  proposedResponse: string;
  riskReasons: string[];
}): { prompt: string; breakdown: PromptBreakdown } {
  const rules = staticPrefix('duplo', false);
  const reasons = p.riskReasons.length ? p.riskReasons.map((r) => `- ${r}`).join('\n') : '- Alteração ou comando de alto risco detectado';
  const deltaBlock = `\n=== MOTIVOS DO ESCALONAMENTO ===\n${reasons}\n\n=== PROPOSTA A REVISAR ===\n${short(p.proposedResponse, 3200)}`;
  const questionBlock = `\n=== PERGUNTA ORIGINAL ===\n${short(p.originalQuestion, 1200)}\n\nValide apenas a segurança e correção do comando ou patch proposto.`;
  const prompt = [rules, deltaBlock, questionBlock].join('\n');
  return {
    prompt,
    breakdown: buildBreakdown(rules, '', '', '', deltaBlock, questionBlock, prompt)
  };
}
