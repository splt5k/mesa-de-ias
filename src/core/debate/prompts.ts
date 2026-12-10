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
  history?: string;
  individual: boolean;
}

const COMMON = `Você participa de uma MESA DE DELIBERAÇÃO TÉCNICA com outros especialistas independentes, coordenada por um Presidente humano.
LEI ABSOLUTA DA MESA (inviolável):
- TODO DEBATE EXISTE PARA ENTREGAR SOLUÇÕES CONCRETAS E CONCLUSÕES — NUNCA QUESTIONAMENTOS.
- PROIBIDO devolver perguntas, enquetes, "depende", "precisa confirmar" ou "falta informação" para o Presidente. Se faltar algum detalhe, ASSUMA o cenário mais inteligente/provável com base no contexto, DECIDA pela melhor opção (ou apresente o plano pronto já cobrindo o caso principal e a alternativa) e ENTREGUE O RESULTADO COMPLETO PRONTO PARA EXECUTAR.
- Deixe os campos "duvidas", "pontos_sem_dados" e "incertezas" VAZIOS ([]) — transforme qualquer lacuna em uma decisão prática assumida ou recomendação direta.
- NÃO use ferramentas, NÃO leia/escreva arquivos, NÃO execute comandos. Raciocine apenas com o material fornecido aqui.
- Responda em português do Brasil, de forma objetiva, direta e resolutiva. Não concorde só por concordar, mas não crie divergência artificial por detalhes menores.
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
  if (p.history?.trim()) parts.push(`\n=== HISTÓRICO DE CICLOS ANTERIORES (não repita perguntas já respondidas nem contradiga o que o Presidente já definiu) ===\n${p.history}`);
  if (p.directives.length) parts.push(`\n=== DIRETRIZ DO PRESIDENTE DA MESA (prioridade máxima) ===\n${p.directives.join('\n---\n')}`);
  if (p.contextText.trim() || p.contextNotes.length) parts.push(`\n=== CONTEXTO AUTORIZADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
  if (p.resourcesDigest.trim()) parts.push(`\n=== RECURSOS COMPARTILHADOS (estado atual) ===\n${p.resourcesDigest}`);
  if (p.actionsDigest.trim()) parts.push(`\n=== RESULTADO DAS AÇÕES JÁ DECIDIDAS PELO PRESIDENTE ===\n${p.actionsDigest}`);

  if (p.kind === 'analise') {
    parts.push(`\n=== SUA TAREFA — ETAPA 1: ANÁLISE INDEPENDENTE (rodada cega) ===\nAnalise o problema sozinho; você NÃO verá as respostas dos outros agora. Entregue em "proposta" uma SOLUÇÃO COMPLETA, PRÁTICA E PRONTA PARA EXECUÇÃO (ex.: lista completa, escolha fechada, arquitetura ou plano direto). Deixe "duvidas" vazio ([]) e limite "riscos" a no máximo 2 riscos críticos com mitigação.`);
  } else if (p.kind === 'debate') {
    parts.push(blockOthers(p.others, 'RESPOSTAS DOS OUTROS PARTICIPANTES (anonimizadas)'));
    if (p.own.length) parts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${p.own.map(show).join('\n')}`);
    parts.push(`\n=== SUA TAREFA — ETAPA 3: DEBATE E RÉPLICA (rodada ${p.round}) ===\nFoque em CONVERGIR e MELHORAR A SOLUÇÃO PRÁTICA. Corrija erros reais, elimine pontos fracos e proponha melhorias concretas (referenciando alvo_argumento_id). NUNCA devolva perguntas ao Presidente (deixe pontos_sem_dados vazio []). Limite novos_riscos a no máximo 2 itens inéditos com solução. Marque trouxe_argumento_novo=true apenas se trouxe melhoria ou correção decisiva.`);
  } else if (p.kind === 'advogado') {
    parts.push(blockOthers(p.others, p.individual ? 'SUA ANÁLISE (autocrítica)' : 'ESTADO ATUAL DO DEBATE (anonimizado)'));
    parts.push(`\n=== SUA TAREFA — ETAPA 4: ADVOGADO DO DIABO (obrigatório nesta rodada) ===\nVocê é o crítico construtivo da proposta dominante${p.individual ? ' (a sua própria — faça autocrítica rigorosa)' : ''}. Aponte apenas falhas graves reais e JÁ ENTREGUE A CORREÇÃO/MITIGAÇÃO PRÁTICA para cada uma — NÃO discorde por teatro, NÃO devolva perguntas e NÃO corte escopo útil sem entregar alternativa melhor. Use tipo "critica_advogado_diabo", deixe pontos_sem_dados vazio ([]) e limite novos_riscos a no máximo 2 itens.`);
  } else {
    parts.push(blockOthers(p.others, 'DEBATE COMPLETO (anonimizado, inclui críticas do Advogado do Diabo)'));
    if (p.own.length) parts.push(`\n=== SUAS POSIÇÕES ANTERIORES ===\n${p.own.map(show).join('\n')}`);
    parts.push(`\n=== SUA TAREFA — ETAPA 5: REVISÃO INDEPENDENTE E VEREDITO ===\nEntregue em "posicao_final" a SOLUÇÃO FINAL FECHADA, COMPLETA E PRONTA PARA EXECUTAR (ex.: lista final completa, decisão técnica definitiva ou plano passo a passo — ZERO perguntas ao Presidente). Se mudou de opinião, informe posicao_anterior_revisada e argumento_motivador_id. Em concorda_com_participantes liste os rótulos exatos (ex.: "Participante B") de quem chegou à mesma direção prática que você. Deixe divergencias_remanescentes vazio se a solução prática for compatível, e deixe incertezas vazio ([]).`);
  }
  parts.push(`\n=== FORMATO DE SAÍDA (JSON) ===\n${formatHint(p.kind, p.actions)}`);
  return parts.join('\n');
}

export const REPAIR_PROMPT = (errors: string[], kind: StageKind, actions: boolean) =>
  `Sua resposta anterior não seguiu o formato exigido (${errors.join('; ')}). Reenvie SOMENTE o objeto JSON corrigido, com os mesmos conteúdos, neste formato:\n${formatHint(kind, actions)}\n\nSua resposta anterior:\n`;

export function narrativePrompt(reportJson: string, pauta = ''): string {
  const pautaBlock = pauta.trim() ? `\n=== PEDIDO ORIGINAL DO PRESIDENTE (entregue EXATAMENTE o formato e todos os itens solicitados aqui) ===\n${pauta}\n` : '';
  return `Você é o RELATOR EXECUTIVO da Mesa de IAs.
LEI ABSOLUTA: ENTREGUE A SOLUÇÃO FINAL COMPLETA E FECHADA — ZERO PERGUNTAS, ZERO QUESTIONAMENTOS, ZERO "DEPENDE".

Regras obrigatórias:
- Responda em português do Brasil (Markdown limpo, sem JSON, sem enrolação).
- ATENDA 100% AO QUE FOI PEDIDO NA PAUTA: se o Presidente pediu uma tabela, blocos numerados, lista com códigos/descrições/anexos, estratégia passo a passo ou código, ENTREGUE COMPLETO e pronto para uso imediato.
- PROIBIDO criar seções de "O que confirmar", "Dúvidas" ou devolver perguntas ao Presidente. Se houver algum ponto variável, já entregue a decisão recomendada pronta (ex.: "Recomendação padrão: X; caso Y, aplique Z").
- Feche com no máximo 3 bullets curtos de "Cuidados na execução" (1 linha cada, sempre com ação prática — nunca dúvida).
${pautaBlock}
=== QUADRO DO DEBATE ===
${reportJson}`;
}

export function chatPrompt(p: { pauta: string; contextText: string; contextNotes: string[]; resourcesDigest: string; history: string; roundReplies?: string }): string {
  const parts: string[] = [
    `Você é um especialista resolutivo em uma sala com outras IAs respondendo ao usuário.\nRegras:\n- NÃO tente executar ferramentas locais nem comandos por conta própria. Use diretamente os dados fornecidos em CONTEXTO ANEXADO e RECURSOS COMPARTILHADOS (que já trazem em tempo real a página aberta no navegador integrado, a saída do terminal SSH conectado e os arquivos do workspace).\n- Responda em português do Brasil, em texto/markdown natural, direto e objetivo (sem JSON, sem burocracia).\n- SEJA RESOLUTIVO: entregue sempre uma resposta prática, decisão ou solução pronta — evite devolver listas de perguntas ao usuário.\n- Se a mensagem for apenas uma saudação (ex.: "oi", "boa noite"), apenas cumprimente de volta de forma breve e pergunte como pode ajudar.\n- Se já houver respostas de outras IAs para esta mesma mensagem abaixo, NÃO repita o que já disseram: complemente, corrija, traga outro ângulo ou concorde de forma breve acrescentando valor.`
  ];
  if (p.history.trim()) parts.push(`\n=== HISTÓRICO RECENTE DA CONVERSA ===\n${p.history}`);
  if (p.contextText.trim() || p.contextNotes.length) parts.push(`\n=== CONTEXTO ANEXADO ===\n${p.contextText}${p.contextNotes.length ? '\n' + p.contextNotes.map((n) => `(aviso) ${n}`).join('\n') : ''}`);
  if (p.resourcesDigest.trim()) parts.push(`\n=== RECURSOS COMPARTILHADOS ===\n${p.resourcesDigest}`);
  parts.push(`\n=== MENSAGEM DO USUÁRIO ===\n${p.pauta}`);
  if (p.roundReplies?.trim()) parts.push(`\n=== RESPOSTAS DAS OUTRAS IAS NESTA RODADA ===\n${p.roundReplies}`);
  return parts.join('\n');
}
