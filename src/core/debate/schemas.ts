import type { AcaoProposta, Estrutura, EstruturaDebate, EstruturaR1, EstruturaRevisao, StageKind } from '../../shared/types';

type Json = Record<string, unknown>;
const str = { type: 'string' };
const bool = { type: 'boolean' };
const strArr = { type: 'array', items: str };
const obj = (props: Record<string, unknown>): Json => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });

const ACAO = obj({
  tipo: { type: 'string', enum: ['criar_arquivo', 'editar_arquivo', 'mover_arquivo', 'remover_arquivo', 'executar_ssh', 'acao_web'] },
  caminho: str,
  destino: str,
  conteudo: str,
  comando: str,
  url: str,
  acao_web: { type: 'string', enum: ['navegar', 'clicar', 'preencher', 'extrair', ''] },
  seletor: str,
  valor: str,
  justificativa: str
});
const ACOES = { type: 'array', items: ACAO };

const ARG = obj({ id: str, tipo: { type: 'string', enum: ['fato', 'hipotese', 'opiniao'] }, texto: str });
const INTERACAO = obj({
  alvo_argumento_id: str,
  tipo: { type: 'string', enum: ['questionamento', 'contradicao', 'pedido_evidencia', 'alternativa', 'correcao', 'defesa', 'critica_advogado_diabo'] },
  texto: str
});

export function schemaFor(kind: StageKind, withActions: boolean): object {
  const a = withActions ? { acoes_propostas: ACOES } : {};
  if (kind === 'analise')
    return obj({ interpretacao: str, proposta: str, argumentos: { type: 'array', items: ARG }, premissas: strArr, riscos: strArr, duvidas: strArr, ...a });
  if (kind === 'debate' || kind === 'advogado')
    return obj({ interacoes: { type: 'array', items: INTERACAO }, novos_riscos: strArr, pontos_sem_dados: strArr, trouxe_argumento_novo: bool, ...a });
  return obj({
    posicao_final: str,
    mudou_de_opiniao: bool,
    posicao_anterior_revisada: str,
    argumento_motivador_id: str,
    justificativa: str,
    concorda_com_participantes: strArr,
    divergencias_remanescentes: strArr,
    incertezas: strArr,
    ...a
  });
}

/** Descrição textual do formato, incluída no prompt (para CLIs sem schema nativo). */
export function formatHint(kind: StageKind, withActions: boolean): string {
  const acoes = withActions
    ? ',\n  "acoes_propostas": [ { "tipo": "criar_arquivo|editar_arquivo|mover_arquivo|remover_arquivo|executar_ssh|acao_web", "caminho": "", "destino": "", "conteudo": "conteúdo completo final do arquivo", "comando": "", "url": "", "acao_web": "navegar|clicar|preencher|extrair|", "seletor": "", "valor": "", "justificativa": "" } ]'
    : '';
  if (kind === 'analise')
    return `{\n  "interpretacao": "como você entendeu o problema",\n  "proposta": "sua proposta/solução",\n  "argumentos": [ { "id": "A1", "tipo": "fato|hipotese|opiniao", "texto": "" } ],\n  "premissas": [""],\n  "riscos": [""],\n  "duvidas": [""]${acoes}\n}`;
  if (kind === 'debate' || kind === 'advogado')
    return `{\n  "interacoes": [ { "alvo_argumento_id": "id do argumento de outro participante", "tipo": "questionamento|contradicao|pedido_evidencia|alternativa|correcao|defesa|critica_advogado_diabo", "texto": "" } ],\n  "novos_riscos": [""],\n  "pontos_sem_dados": [""],\n  "trouxe_argumento_novo": true${acoes}\n}`;
  return `{\n  "posicao_final": "",\n  "mudou_de_opiniao": false,\n  "posicao_anterior_revisada": "posição que você tinha antes (vazio se não mudou)",\n  "argumento_motivador_id": "id do argumento que motivou a mudança (vazio se não mudou)",\n  "justificativa": "",\n  "concorda_com_participantes": ["Participante X"],\n  "divergencias_remanescentes": [""],\n  "incertezas": [""]${acoes}\n}`;
}

// ---------------------------------------------------------------- validação / normalização
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const sa = (v: unknown) => (Array.isArray(v) ? v.map(s).filter((x) => x.trim()) : []);

/** Extrai o primeiro objeto JSON da resposta (aceita cercas ```json). */
export function extractJson(raw: string): unknown | null {
  const t = raw.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [t, fence?.[1] ?? ''];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      /* continua */
    }
  }
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(t.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

const REQUIRED: Record<StageKind, string[]> = {
  analise: ['interpretacao', 'proposta', 'argumentos'],
  debate: ['interacoes', 'trouxe_argumento_novo'],
  advogado: ['interacoes', 'trouxe_argumento_novo'],
  revisao: ['posicao_final', 'mudou_de_opiniao', 'justificativa'],
  chat: [],
  duplo: []
};

export function validate(kind: StageKind, o: unknown): string[] {
  if (!isObj(o)) return ['A resposta não é um objeto JSON.'];
  const errs: string[] = [];
  for (const k of REQUIRED[kind]) if (!(k in o)) errs.push(`Campo obrigatório ausente: ${k}`);
  if (kind === 'analise' && 'argumentos' in o && !Array.isArray(o.argumentos)) errs.push('argumentos deve ser lista');
  if ((kind === 'debate' || kind === 'advogado') && 'interacoes' in o && !Array.isArray(o.interacoes)) errs.push('interacoes deve ser lista');
  if ((kind === 'debate' || kind === 'advogado') && 'trouxe_argumento_novo' in o && typeof o.trouxe_argumento_novo !== 'boolean') errs.push('trouxe_argumento_novo deve ser booleano');
  if (kind === 'revisao' && 'mudou_de_opiniao' in o && typeof o.mudou_de_opiniao !== 'boolean') errs.push('mudou_de_opiniao deve ser booleano');
  return errs;
}

function normAcoes(v: unknown): AcaoProposta[] {
  if (!Array.isArray(v)) return [];
  const tipos = ['criar_arquivo', 'editar_arquivo', 'mover_arquivo', 'remover_arquivo', 'executar_ssh', 'acao_web'];
  return v.filter(isObj).filter((a) => tipos.includes(s(a.tipo))).map((a) => ({
    tipo: s(a.tipo) as AcaoProposta['tipo'],
    caminho: s(a.caminho),
    destino: s(a.destino),
    conteudo: s(a.conteudo),
    comando: s(a.comando),
    url: s(a.url),
    acao_web: (['navegar', 'clicar', 'preencher', 'extrair'].includes(s(a.acao_web)) ? s(a.acao_web) : '') as AcaoProposta['acao_web'],
    seletor: s(a.seletor),
    valor: s(a.valor),
    justificativa: s(a.justificativa)
  }));
}

const ARG_TIPOS = ['fato', 'hipotese', 'opiniao'];
const INT_TIPOS = ['questionamento', 'contradicao', 'pedido_evidencia', 'alternativa', 'correcao', 'defesa', 'critica_advogado_diabo'];

/** Normaliza para o tipo forte. `letter` renumera ids de argumentos (A1, A2…) de forma determinística. */
export function normalize(kind: StageKind, o: Json, letter: string): Estrutura {
  const acoes = normAcoes(o.acoes_propostas);
  if (kind === 'analise') {
    const args = (Array.isArray(o.argumentos) ? o.argumentos : []).filter(isObj).map((a, i) => ({
      id: `${letter}${i + 1}`,
      tipo: (ARG_TIPOS.includes(s(a.tipo)) ? s(a.tipo) : 'opiniao') as 'fato' | 'hipotese' | 'opiniao',
      texto: s(a.texto)
    }));
    const r: EstruturaR1 = { interpretacao: s(o.interpretacao), proposta: s(o.proposta), argumentos: args, premissas: sa(o.premissas), riscos: sa(o.riscos), duvidas: sa(o.duvidas), acoes_propostas: acoes };
    return r;
  }
  if (kind === 'debate' || kind === 'advogado') {
    const r: EstruturaDebate = {
      interacoes: (Array.isArray(o.interacoes) ? o.interacoes : []).filter(isObj).map((i) => ({
        alvo_argumento_id: s(i.alvo_argumento_id),
        tipo: (INT_TIPOS.includes(s(i.tipo)) ? s(i.tipo) : kind === 'advogado' ? 'critica_advogado_diabo' : 'questionamento') as EstruturaDebate['interacoes'][number]['tipo'],
        texto: s(i.texto)
      })),
      novos_riscos: sa(o.novos_riscos),
      pontos_sem_dados: sa(o.pontos_sem_dados),
      trouxe_argumento_novo: o.trouxe_argumento_novo === true,
      acoes_propostas: acoes
    };
    return r;
  }
  const r: EstruturaRevisao = {
    posicao_final: s(o.posicao_final),
    mudou_de_opiniao: o.mudou_de_opiniao === true,
    posicao_anterior_revisada: s(o.posicao_anterior_revisada),
    argumento_motivador_id: s(o.argumento_motivador_id),
    justificativa: s(o.justificativa),
    concorda_com_participantes: sa(o.concorda_com_participantes),
    divergencias_remanescentes: sa(o.divergencias_remanescentes),
    incertezas: sa(o.incertezas),
    acoes_propostas: acoes
  };
  return r;
}

export interface ParseOutcome {
  structured: Estrutura | null;
  errors: string[];
}

export function parseStructured(kind: StageKind, raw: string, letter: string): ParseOutcome {
  const j = extractJson(raw);
  if (j === null) return { structured: null, errors: ['Nenhum objeto JSON encontrado na resposta.'] };
  const errors = validate(kind, j);
  if (errors.length) return { structured: null, errors };
  return { structured: normalize(kind, j as Json, letter), errors: [] };
}
