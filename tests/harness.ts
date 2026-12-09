import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LIMITS, PROVIDER_IDS, type AcaoProposta, type MeetingEvent, type ProviderCapabilities, type ProviderId, type Turn } from '../src/shared/types';
import { MeetingRepo } from '../src/core/meetings/repo';
import { DebateRun, type EngineDeps } from '../src/core/debate/engine';
import { buildContext } from '../src/core/context/store';
import type { InvokeRequest, InvokeResult } from '../src/core/providers/types';

export type Responder = (provider: ProviderId, req: InvokeRequest, call: number) => Promise<InvokeResult> | InvokeResult;

export const caps = (over: Partial<ProviderCapabilities> = {}): ProviderCapabilities => ({ images: true, effort: true, structuredOutput: true, efforts: ['low', 'high'], notes: [], validated: true, ...over });

export function kindOf(prompt: string): 'analise' | 'debate' | 'advogado' | 'revisao' {
  if (prompt.includes('ETAPA 1:')) return 'analise';
  if (prompt.includes('ETAPA 3:')) return 'debate';
  if (prompt.includes('ETAPA 4:')) return 'advogado';
  return 'revisao';
}
export const labelOf = (prompt: string) => (prompt.match(/Você é o \*\*(Participante [A-Z])\*\*/) ?? [])[1] ?? '?';
export const ok = (o: unknown): InvokeResult => ({ ok: true, text: JSON.stringify(o) });

export function defaultReply(provider: ProviderId, req: InvokeRequest, opts: { agree?: boolean; novel?: boolean; fact?: boolean } = {}): InvokeResult {
  const k = kindOf(req.prompt);
  const label = labelOf(req.prompt);
  const letter = label.slice(-1);
  if (k === 'analise')
    return ok({ interpretacao: `int ${label}`, proposta: `proposta de ${label}`, argumentos: [{ id: 'x', tipo: opts.fact === false ? 'opiniao' : 'fato', texto: `argumento ${label} ${Math.random()}` }, { id: 'y', tipo: 'hipotese', texto: 'hip' }], premissas: ['p'], riscos: [`risco ${label}`], duvidas: [`duvida ${label}`] });
  if (k === 'debate' || k === 'advogado')
    return ok({ interacoes: [{ alvo_argumento_id: `${letter === 'A' ? 'B' : 'A'}1`, tipo: k === 'advogado' ? 'critica_advogado_diabo' : 'questionamento', texto: `Questionamento substantivo número ${Math.random()} sobre a premissa e a escalabilidade da proposta` }], novos_riscos: opts.novel === false ? [] : [`novo risco ${Math.random()}`], pontos_sem_dados: [], trouxe_argumento_novo: opts.novel !== false });
  return ok({ posicao_final: `posição final ${label}`, mudou_de_opiniao: false, posicao_anterior_revisada: '', argumento_motivador_id: '', justificativa: 'mantida', concorda_com_participantes: opts.agree ? ['Participante A', 'Participante B', 'Participante C'].filter((l) => l !== label) : [], divergencias_remanescentes: opts.agree ? [] : ['diverge em X'], incertezas: ['incerteza'] });
}

export interface Harness {
  dir: string;
  repo: MeetingRepo;
  meetingId: string;
  run: DebateRun;
  events: MeetingEvent[];
  prompts: { provider: ProviderId; prompt: string; kind: string }[];
  proposed: { proposedBy: string; actions: AcaoProposta[] }[];
  runs: unknown[];
  turns(): Turn[];
  cleanup(): void;
}

export function makeHarness(respond: Responder, opts: { providers?: ProviderId[]; limits?: Partial<typeof DEFAULT_LIMITS>; permission?: 'somente_leitura' | 'acao_autorizada'; capsFor?: (p: ProviderId) => ProviderCapabilities } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'mesa-t-'));
  const enabled = opts.providers ?? ['claude', 'codex', 'gemini'];
  const repo = new MeetingRepo(join(dir, 'meetings'), {
    limits: { ...DEFAULT_LIMITS, ...opts.limits },
    participants: () => PROVIDER_IDS.map((p) => ({ provider: p, enabled: enabled.includes(p), model: '', effort: '' as const }))
  });
  const m = repo.create({ name: 'Teste', subject: 'assunto' });
  if (opts.permission) repo.update(m.id, { permission: opts.permission });
  const events: MeetingEvent[] = [];
  const prompts: Harness['prompts'] = [];
  const proposed: Harness['proposed'] = [];
  const runs: unknown[] = [];
  const calls = new Map<string, number>();
  const deps: EngineDeps = {
    meeting: () => repo.get(m.id),
    setMeeting: (patch) => repo.update(m.id, patch),
    invoke: async (provider, req) => {
      const n = (calls.get(provider) ?? 0) + 1;
      calls.set(provider, n);
      prompts.push({ provider, prompt: req.prompt, kind: kindOf(req.prompt) });
      return respond(provider, req, n);
    },
    capabilities: (p) => (opts.capsFor ? opts.capsFor(p) : caps()),
    contextFor: (_p, o) => buildContext(repo.context(m.id), o),
    appendEvent: (e) => {
      repo.appendEvent(m.id, e);
      events.push(e);
    },
    emitRun: (s) => runs.push(s),
    terminal: () => {},
    proposeActions: (_c, by, actions) => proposed.push({ proposedBy: by, actions }),
    resourcesDigest: async () => '',
    actionsDigest: () => '',
    tickMs: 0
  };
  const run = new DebateRun(deps);
  return { dir, repo, meetingId: m.id, run, events, prompts, proposed, runs, turns: () => events.filter((e): e is Turn => e.type === 'turn'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
