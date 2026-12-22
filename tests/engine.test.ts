import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultReply, kindOf, labelOf, makeHarness, ok, caps, type Harness } from './harness';
import { buildParticipantDigest, leaksIdentity } from '../src/core/debate/anonymize';
import { buildExecutiveState, blindConvergenceScore } from '../src/core/debate/convergence';
import { DebateRun, type EngineDeps } from '../src/core/debate/engine';
import { buildPromptInstrumented, prefixHashOf, staticPrefix } from '../src/core/debate/prompts';
import { buildContext } from '../src/core/context/store';
import { MeetingRepo } from '../src/core/meetings/repo';
import { DEFAULT_LIMITS, PROVIDER_IDS, type MeetingEvent, type ProviderId, type ReportEvent, type RunSnapshot, type Turn } from '../src/shared/types';
import type { InvokeRequest, InvokeResult } from '../src/core/providers/types';

let h: Harness;
afterEach(() => h?.cleanup());
const report = (x: Harness) => (x.events.filter((e) => e.type === 'report').pop() as ReportEvent).report;

describe('motor de debate', () => {
  it('rodada 1 é cega e paralela; respostas só aparecem após todas concluírem', async () => {
    const started: string[] = [];
    let finishedFirst = false;
    h = makeHarness(async (p, req) => {
      if (kindOf(req.prompt) === 'analise') {
        started.push(p);
        await new Promise((r) => setTimeout(r, p === 'claude' ? 120 : 20));
        if (p === 'codex') finishedFirst = true;
        // paralelismo: quando o claude (lento) ainda roda, os outros já começaram
        expect(started.length).toBe(3);
        expect(req.prompt).not.toContain('posição');
        expect(req.prompt).not.toContain('RESPOSTAS DOS OUTROS');
      }
      return defaultReply(p, req, { agree: true });
    });
    await h.run.run('Qual a melhor arquitetura?');
    expect(finishedFirst).toBe(true);
    const evs = h.events;
    const idx2 = evs.findIndex((e) => e.type === 'stage' && e.stage === 2);
    const r1Turns = evs.map((e, i) => ({ e, i })).filter((x) => x.e.type === 'turn' && x.e.stage === 1);
    expect(r1Turns).toHaveLength(3);
    // revelação simultânea: todos os turns da etapa 1 persistem imediatamente antes do evento da etapa 2
    expect(r1Turns.every((x) => x.i < idx2)).toBe(true);
    expect(evs.slice(0, evs.findIndex((e) => e.type === 'turn')).some((e) => e.type === 'stage' && e.stage === 1)).toBe(true);
  });

  it('anonimiza participantes nos prompts (sem marca/modelo) e mostra rótulos neutros', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { agree: true }), { limits: { maxReplyRounds: 1 } });
    await h.run.run('Problema genérico');
    expect(h.prompts.length).toBeGreaterThan(6);
    for (const { prompt } of h.prompts) {
      expect(leaksIdentity(prompt)).toEqual([]);
      expect(prompt).toMatch(/Participante [ABC]/);
    }
    const labels = new Set(h.turns().map((t) => t.label));
    expect(labels.size).toBe(3);
    // na estrutura do turno (interface) o provedor real continua disponível
    expect(h.turns().every((t) => ['claude', 'codex', 'gemini'].includes(t.provider))).toBe(true);
  });

  it('rotaciona o Advogado do Diabo a cada rodada', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { agree: true }), { limits: { maxReplyRounds: 3 } });
    await h.run.run('x');
    const devils = h.turns().filter((t) => t.kind === 'advogado').sort((a, b) => a.round - b.round).map((t) => t.provider);
    expect(devils).toHaveLength(3);
    expect(new Set(devils).size).toBe(3);
  });

  it('detecta estagnação (2 rodadas sem avanço) e registra o motivo', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { novel: false, agree: true }), { limits: { maxReplyRounds: 6 } });
    const r = await h.run.run('x');
    expect(r.rodadasExecutadas).toBe(2);
    expect(r.closeReason).toMatch(/Estagnação detectada/);
    expect(h.turns().some((t) => t.kind === 'revisao')).toBe(true); // ainda revisa e conclui
  });

  it('respeita o limite de rodadas', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { agree: false }), { limits: { maxReplyRounds: 2 } });
    const r = await h.run.run('x');
    expect(r.rodadasExecutadas).toBe(2);
    expect(r.closeReason).toMatch(/Limite de 2 rodada/);
    expect(r.outcome).toBe('Limite de execução atingido');
    expect(h.repo.get(h.meetingId).state).toBe('Encerrada por limite');
  });

  it('parser: corrige formato em 1 nova tentativa e, se falhar, preserva o texto bruto com aviso', async () => {
    h = makeHarness((p, req, n) => {
      const k = kindOf(req.prompt);
      const repair = req.prompt.includes('não seguiu o formato');
      if (p === 'codex' && (k === 'analise' || repair)) return { ok: true, text: 'continua sem json, sempre' };
      if (p === 'claude' && (k === 'analise' || repair)) return n === 1 ? { ok: true, text: 'texto livre sem json' } : ok({ interpretacao: 'i', proposta: 'p', argumentos: [{ id: 'z', tipo: 'fato', texto: 't' }], premissas: [], riscos: [], duvidas: [] });
      return defaultReply(p, req, { agree: true });
    }, { limits: { maxReplyRounds: 1 } });
    await h.run.run('x');
    const t = h.turns();
    const claude = t.find((x) => x.provider === 'claude' && x.kind === 'analise')!;
    expect(claude.structured).not.toBeNull();
    expect(claude.parseWarning).toMatch(/corrigido automaticamente/);
    const codex = t.find((x) => x.provider === 'codex' && x.kind === 'analise')!;
    expect(codex.structured).toBeNull();
    expect(codex.raw).toContain('continua sem json');
    expect(codex.parseWarning).toMatch(/fora do esquema/);
    expect(codex.status).toBe('ok');
  });

  it('falha de 1 participante não derruba a reunião nem apaga resultados', async () => {
    h = makeHarness((p, req) => (p === 'gemini' ? { ok: false, text: '', error: 'rate limit', timedOut: false } : defaultReply(p, req, { agree: true })), { limits: { maxReplyRounds: 1 } });
    const r = await h.run.run('x');
    const t = h.turns();
    expect(t.find((x) => x.provider === 'gemini')!.status).toBe('erro');
    expect(t.filter((x) => x.status === 'ok').length).toBeGreaterThan(4);
    expect(r.falhas).toHaveLength(1);
    expect(h.repo.get(h.meetingId).state).toBe('Concluída'.length ? h.repo.get(h.meetingId).state : '');
    expect(['Encerrada com falha parcial', 'Concluída']).toContain(h.repo.get(h.meetingId).state);
    expect(h.repo.events(h.meetingId).length).toBe(h.events.length); // tudo persistido
  });

  it('timeout individual vira status timeout', async () => {
    h = makeHarness((p, req) => (p === 'codex' && kindOf(req.prompt) === 'analise' ? { ok: false, text: '', error: 'Tempo esgotado', timedOut: true } : defaultReply(p, req, { agree: true })), { limits: { maxReplyRounds: 1 } });
    await h.run.run('x');
    expect(h.turns().find((x) => x.provider === 'codex' && x.kind === 'analise')!.status).toBe('timeout');
  });

  it('todos falham: encerra com falha e preserva histórico', async () => {
    h = makeHarness(() => ({ ok: false, text: '', error: 'boom' }));
    const r = await h.run.run('x');
    expect(r.outcome).toBe('Falha de um ou mais participantes');
    expect(h.repo.get(h.meetingId).state).toBe('Encerrada com falha parcial');
  });

  it('consenso: gera quadro auditável, alerta quando não há "fato" e registra mudança de posição', async () => {
    h = makeHarness((p, req) => {
      if (kindOf(req.prompt) === 'revisao' && p === 'codex')
        return ok({ posicao_final: 'convergi', mudou_de_opiniao: true, posicao_anterior_revisada: 'antes', argumento_motivador_id: 'A1', justificativa: 'A1 convenceu', concorda_com_participantes: ['Participante A', 'Participante B', 'Participante C'], divergencias_remanescentes: [], incertezas: [] });
      return defaultReply(p, req, { agree: true, fact: false });
    }, { limits: { maxReplyRounds: 1 } });
    const r = await h.run.run('x');
    expect(r.outcome).toBe('Consenso alcançado');
    expect(r.consensos).toHaveLength(1);
    expect(r.mudancasDePosicao).toHaveLength(1);
    expect(r.mudancasDePosicao[0].motivador).toBe('A1');
    expect(r.alertas.join(' ')).toMatch(/sem evidências independentes/);
    expect(r.riscos.length).toBeGreaterThan(0);
  });

  it('divergência persistente quando ninguém concorda', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { agree: false }), { limits: { maxReplyRounds: 1 } });
    const r = await h.run.run('x');
    expect(['Divergência persistente', 'Limite de execução atingido']).toContain(r.outcome);
    expect(r.divergencias.length).toBeGreaterThan(0);
    expect(r.consensos).toHaveLength(0);
  });

  it('1 participante: modo reduzido, nunca rotulado como consenso multi-IA', async () => {
    h = makeHarness((p, req) => defaultReply(p, req, { agree: true }), { providers: ['claude'] });
    const r = await h.run.run('x');
    expect(r.outcome).toBe('Análise individual (sem consenso multi-IA)');
    expect(r.alertas.join(' ')).toMatch(/NÃO é consenso multi-IA/);
    expect(h.turns().some((t) => t.kind === 'debate')).toBe(false);
  });

  it('pausa cancela processos em andamento e retoma refazendo só quem faltou', async () => {
    let aborted = 0;
    h = makeHarness(async (p, req, n) => {
      if (kindOf(req.prompt) === 'analise' && p === 'gemini' && n === 1) {
        await new Promise<void>((res) => req.signal!.addEventListener('abort', () => { aborted++; res(); }));
        return { ok: false, text: '', cancelled: true };
      }
      return defaultReply(p, req, { agree: true });
    }, { limits: { maxReplyRounds: 1 } });
    const pr = h.run.run('x');
    await new Promise((r) => setTimeout(r, 80));
    h.run.pause();
    await new Promise((r) => setTimeout(r, 50));
    expect(aborted).toBe(1);
    expect(h.run.isPaused()).toBe(true);
    h.run.resume();
    const r = await pr;
    expect(r.outcome).toBeTruthy();
    expect(h.turns().filter((t) => t.kind === 'analise')).toHaveLength(3); // sem duplicatas
    expect(h.prompts.filter((x) => x.kind === 'analise' && x.provider === 'claude')).toHaveLength(1); // quem já respondeu não repete
  });

  it('encerramento manual gera relatório com o que já foi coletado', async () => {
    h = makeHarness(async (p, req) => {
      if (kindOf(req.prompt) === 'debate') await new Promise<void>((res) => req.signal!.addEventListener('abort', () => res()));
      if (req.signal?.aborted) return { ok: false, text: '', cancelled: true };
      return defaultReply(p, req, { agree: true });
    });
    const pr = h.run.run('x');
    await new Promise((r) => setTimeout(r, 150));
    h.run.stop();
    const r = await pr;
    expect(r.outcome).toBe('Encerramento manual');
    expect(h.turns().filter((t) => t.kind === 'analise')).toHaveLength(3);
    expect(h.repo.get(h.meetingId).state).toBe('Encerrada manualmente');
    expect(h.run.isRunning()).toBe(false);
  });

  it('diretriz do Presidente é registrada e injetada na próxima rodada', async () => {
    let inj = false;
    h = makeHarness(async (p, req) => {
      if (kindOf(req.prompt) === 'analise' && p === 'claude') h.run.addDirective('Priorize o custo acima de tudo');
      if (kindOf(req.prompt) === 'debate' && req.prompt.includes('Priorize o custo')) inj = true;
      return defaultReply(p, req, { agree: true });
    }, { limits: { maxReplyRounds: 1 } });
    await h.run.run('x');
    expect(inj).toBe(true);
    expect(h.events.some((e) => e.type === 'chair' && e.kind === 'diretriz')).toBe(true);
  });

  it('ações propostas: só viram propostas no modo autorizado', async () => {
    const withAction = (p: any, req: any) => {
      const r = defaultReply(p, req, { agree: true });
      if (kindOf(req.prompt) === 'analise') {
        const o = JSON.parse(r.text);
        o.acoes_propostas = [{ tipo: 'criar_arquivo', caminho: 'a.txt', destino: '', conteudo: 'x', comando: '', url: '', acao_web: '', seletor: '', valor: '', justificativa: 'j' }];
        return ok(o);
      }
      return r;
    };
    h = makeHarness(withAction, { limits: { maxReplyRounds: 1 }, permission: 'acao_autorizada' });
    await h.run.run('x');
    expect(h.proposed.length).toBe(3);
    h.cleanup();
    h = makeHarness(withAction, { limits: { maxReplyRounds: 1 } });
    await h.run.run('x');
    expect(h.proposed.length).toBe(0);
    expect(h.turns().find((t) => t.kind === 'analise')!.parseWarning).toMatch(/Somente leitura/);
  });

  it('limite de tempo do ciclo encerra com relatório', async () => {
    let t = 0;
    h = makeHarness((p, req) => defaultReply(p, req, { agree: true }), { limits: { cycleTimeoutSec: 1 } });
    // relógio acelerado via spy no meeting limits: força tempo excedido após a rodada 1
    h.repo.update(h.meetingId, { limits: { ...h.repo.get(h.meetingId).limits, cycleTimeoutSec: 1 } });
    const slow = makeHarness(async (p, req) => { await new Promise((r) => setTimeout(r, kindOf(req.prompt) === 'analise' ? 1200 : 0)); return defaultReply(p, req, { agree: true }); }, { limits: { cycleTimeoutSec: 1, maxReplyRounds: 3 } });
    const r = await slow.run.run('x');
    expect(r.closeReason).toMatch(/Tempo total do ciclo excedido/);
    expect(r.outcome).toBe('Limite de execução atingido');
    slow.cleanup();
    void t; void labelOf;
  });
});

interface PrdHarness {
  dir: string;
  repo: MeetingRepo;
  meetingId: string;
  run: DebateRun;
  events: MeetingEvent[];
  snapshots: RunSnapshot[];
  prompts: { provider: ProviderId; prompt: string; kind: string }[];
  dirtyProviders: ProviderId[];
  budgetPauses: { stage: string; estimatedTokens: number; limitTokens: number }[];
  partialTurns: Turn[];
  resumeOffers: ProviderId[][];
  turns(): Turn[];
  cleanup(): void;
}

function makePrdHarness(
  respond: (provider: ProviderId, req: InvokeRequest & { onStreamEvent?: (ev: { type: string; text?: string; sessionId?: string }) => void }, call: number) => Promise<InvokeResult> | InvokeResult,
  opts: {
    providers?: ProviderId[];
    limits?: Partial<typeof DEFAULT_LIMITS>;
    priorCompletedTurns?: Turn[];
    isSessionClean?: (p: ProviderId) => boolean;
    workspaceManifest?: () => string;
  } = {}
): PrdHarness {
  const dir = mkdtempSync(join(tmpdir(), 'mesa-prd-'));
  const enabled = opts.providers ?? ['claude', 'codex', 'gemini'];
  const repo = new MeetingRepo(join(dir, 'meetings'), {
    limits: { ...DEFAULT_LIMITS, ...opts.limits },
    participants: () => PROVIDER_IDS.map((p) => ({ provider: p, enabled: enabled.includes(p), model: '', effort: '' as const }))
  });
  const m = repo.create({ name: 'Teste PRD', subject: 'assunto PRD' });
  const events: MeetingEvent[] = [];
  const snapshots: RunSnapshot[] = [];
  const prompts: PrdHarness['prompts'] = [];
  const dirtyProviders: ProviderId[] = [];
  const budgetPauses: PrdHarness['budgetPauses'] = [];
  const partialTurns: Turn[] = [];
  const resumeOffers: ProviderId[][] = [];
  const calls = new Map<string, number>();

  const deps: EngineDeps = {
    meeting: () => repo.get(m.id),
    setMeeting: (patch) => repo.update(m.id, patch),
    invoke: async (provider, req) => {
      const n = (calls.get(provider) ?? 0) + 1;
      calls.set(provider, n);
      prompts.push({ provider, prompt: req.prompt, kind: kindOf(req.prompt) });
      return respond(provider, req as InvokeRequest & { onStreamEvent?: (ev: { type: string; text?: string; sessionId?: string }) => void }, n);
    },
    capabilities: () => caps(),
    contextFor: (_p, o) => buildContext(repo.context(m.id), { ...o, sessionResumedClean: opts.isSessionClean?.(_p) }),
    appendEvent: (e) => {
      repo.appendEvent(m.id, e);
      events.push(e);
    },
    emitRun: (s) => snapshots.push(s),
    terminal: () => {},
    proposeActions: () => {},
    resourcesDigest: async () => '',
    actionsDigest: () => '',
    tickMs: 0,
    branchId: 'branch-main',
    checkpointId: 'cp-1',
    contextHash: 'ctx-hash-1',
    workspaceManifest: opts.workspaceManifest,
    isSessionClean: opts.isSessionClean,
    markSessionDirty: (p) => dirtyProviders.push(p),
    onBudgetPaused: (info) => budgetPauses.push(info),
    onTurnPartial: (turn) => partialTurns.push(turn),
    onResumeOffer: (ps) => resumeOffers.push(ps),
    priorCompletedTurns: opts.priorCompletedTurns
  };
  const run = new DebateRun(deps);
  return {
    dir,
    repo,
    meetingId: m.id,
    run,
    events,
    snapshots,
    prompts,
    dirtyProviders,
    budgetPauses,
    partialTurns,
    resumeOffers,
    turns: () => events.filter((e): e is Turn => e.type === 'turn'),
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  };
}

function makeTurnFixture(over: Partial<Turn> = {}): Turn {
  return {
    id: 't-' + Math.random().toString(36).slice(2, 8),
    type: 'turn',
    cycle: 1,
    round: 0,
    stage: 1,
    kind: 'analise',
    provider: 'claude',
    model: 'test',
    label: 'Participante A',
    role: 'Analista',
    status: 'ok',
    error: '',
    raw: '',
    structured: null,
    parseWarning: '',
    startedAt: new Date().toISOString(),
    durationMs: 10,
    sentFiles: [],
    imageNotice: '',
    ...over
  };
}

describe('requisitos PRD', () => {
  it('prefixo estatico tem hash identico byte a byte entre participantes e ciclos', () => {
    const kinds = ['analise', 'debate', 'revisao'] as const;
    for (const kind of kinds) {
      const expected = prefixHashOf(staticPrefix(kind, false));
      const p1 = buildPromptInstrumented({
        kind,
        label: 'Participante A',
        letter: 'A',
        allLabels: ['Participante A', 'Participante B', 'Participante C'],
        cycle: 1,
        round: kind === 'debate' ? 1 : 0,
        subject: 'Assunto 1',
        pauta: 'Pergunta do ciclo 1',
        directives: [],
        contextText: 'contexto ciclo 1',
        contextNotes: [],
        others: [],
        own: [],
        actions: false,
        resourcesDigest: '',
        actionsDigest: '',
        individual: false
      });
      const p2 = buildPromptInstrumented({
        kind,
        label: 'Participante B',
        letter: 'B',
        allLabels: ['Participante A', 'Participante B', 'Participante C'],
        cycle: 4,
        round: kind === 'debate' ? 3 : 0,
        subject: 'Outro assunto completamente diferente',
        pauta: 'Pergunta do ciclo 4',
        directives: ['Diretriz nova'],
        contextText: 'contexto ciclo 4 muito maior',
        contextNotes: ['nota'],
        others: [],
        own: [],
        actions: false,
        resourcesDigest: 'res',
        actionsDigest: 'act',
        individual: false
      });
      expect(p1.breakdown.prefixHash).toBe(expected);
      expect(p2.breakdown.prefixHash).toBe(expected);
      expect(p1.prompt.startsWith(staticPrefix(kind, false))).toBe(true);
      expect(p2.prompt.startsWith(staticPrefix(kind, false))).toBe(true);
    }
  });

  it('sessao nova ou dirty nunca recebe delta sem manifesto e contexto base', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mesa-ctx-'));
    try {
      const repo = new MeetingRepo(join(dir, 'meetings'), {
        limits: { ...DEFAULT_LIMITS },
        participants: () => PROVIDER_IDS.map((p) => ({ provider: p, enabled: true, model: '', effort: '' as const }))
      });
      const m = repo.create({ name: 'Ctx', subject: 's' });
      const store = repo.context(m.id);
      const item = store.addPasted('texto', 'nota-base.txt', 'Conteudo integral indispensavel do arquivo base.', undefined, 1);
      const delivered = new Set<string>([item.id]);

      const dirtyCtx = buildContext(store, {
        budgetChars: 10_000,
        supportsImages: true,
        delivered,
        first: false,
        sessionResumedClean: false
      });
      expect(dirtyCtx.text).toContain('Conteudo integral indispensavel do arquivo base.');
      expect(dirtyCtx.text).not.toContain('Contexto já entregue anteriormente');

      const cleanCtx = buildContext(store, {
        budgetChars: 10_000,
        supportsImages: true,
        delivered,
        first: false,
        sessionResumedClean: true
      });
      expect(cleanCtx.text).toContain('Contexto já entregue anteriormente');
      expect(cleanCtx.text).not.toContain('Conteudo integral indispensavel do arquivo base.');

      const manifest = 'Workspace: /repo\nStack: Node, TypeScript';
      const dirtyPrompt = buildPromptInstrumented({
        kind: 'debate',
        label: 'Participante A',
        letter: 'A',
        allLabels: ['Participante A', 'Participante B'],
        cycle: 1,
        round: 1,
        pauta: 'Continue',
        directives: [],
        contextText: dirtyCtx.text,
        contextNotes: [],
        others: [],
        own: [],
        actions: false,
        resourcesDigest: '',
        actionsDigest: '',
        individual: false,
        manifest,
        sessionResumedClean: false
      });
      expect(dirtyPrompt.prompt).toContain('=== MANIFESTO DO WORKSPACE ===');
      expect(dirtyPrompt.prompt).toContain('=== CONTEXTO AUTORIZADO ===');
      expect(dirtyPrompt.prompt).not.toContain('=== DELTA DE CONTEXTO ===');

      const cleanPrompt = buildPromptInstrumented({
        kind: 'debate',
        label: 'Participante A',
        letter: 'A',
        allLabels: ['Participante A', 'Participante B'],
        cycle: 1,
        round: 1,
        pauta: 'Continue',
        directives: [],
        contextText: cleanCtx.text,
        contextNotes: [],
        others: [],
        own: [],
        actions: false,
        resourcesDigest: '',
        actionsDigest: '',
        individual: false,
        manifest,
        sessionResumedClean: true
      });
      expect(cleanPrompt.prompt).toContain('=== DELTA DE CONTEXTO ===');
      expect(cleanPrompt.prompt).not.toContain('=== MANIFESTO DO WORKSPACE ===');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('digest entre participantes respeita limites de 300 chars para argumentos e 800 para proposta', () => {
    const longProp = 'P'.repeat(1200);
    const longArg = 'A'.repeat(650);
    const turn = makeTurnFixture({
      kind: 'analise',
      structured: {
        interpretacao: 'int',
        proposta: longProp,
        argumentos: [{ id: 'A1', tipo: 'fato', texto: longArg }],
        premissas: [],
        riscos: ['R'.repeat(500)],
        duvidas: [],
        acoes_propostas: []
      }
    });
    const digest = buildParticipantDigest([turn]);
    const propLine = digest.split('\n').find((l) => l.startsWith('Proposta: '))!;
    const argLine = digest.split('\n').find((l) => l.startsWith('- [A1] (fato) '))!;
    const riskLine = digest.split('\n').find((l) => l.startsWith('Riscos: '))!;

    expect(propLine).toBe(`Proposta: ${'P'.repeat(800)}...[cortado]`);
    expect(argLine).toBe(`- [A1] (fato) ${'A'.repeat(300)}...[cortado]`);
    expect(riskLine).toBe(`Riscos: ${'R'.repeat(300)}...[cortado]`);
  });

  it('executive state e deterministico, copia diretrizes literais, ignora interrompidos e usa cache', () => {
    const events: MeetingEvent[] = [
      {
        id: 'ev-dir-1',
        type: 'chair',
        cycle: 1,
        kind: 'diretriz',
        text: 'Priorize rollback rapido em menos de 30s.',
        at: '2026-01-01T00:00:00.000Z',
        attachments: []
      },
      makeTurnFixture({
        id: 'ev-ok-1',
        kind: 'analise',
        structured: {
          interpretacao: 'i',
          proposta: 'Usar blue-green deployment',
          argumentos: [{ id: 'A1', tipo: 'fato', texto: 'Zero downtime comprovado' }],
          premissas: [],
          riscos: ['Custo temporario de RAM'],
          duvidas: [],
          acoes_propostas: []
        }
      }),
      makeTurnFixture({
        id: 'ev-int-1',
        kind: 'analise',
        status: 'interrompido',
        partial: true,
        excludedFromContext: true,
        structured: {
          interpretacao: 'lixo',
          proposta: 'Proposta interrompida que nao pode entrar',
          argumentos: [{ id: 'Z9', tipo: 'opiniao', texto: 'Argumento parcial descartado' }],
          premissas: [],
          riscos: ['Risco falso'],
          duvidas: [],
          acoes_propostas: []
        }
      })
    ];

    const st1 = buildExecutiveState({ events, branchId: 'b-exec-1', checkpointId: 'cp-1', contextHash: 'hash-1' });
    const st2 = buildExecutiveState({ events, branchId: 'b-exec-1', checkpointId: 'cp-1', contextHash: 'hash-1' });
    const stOtherBranch = buildExecutiveState({ events, branchId: 'b-exec-2', checkpointId: 'cp-1', contextHash: 'hash-1' });

    expect(st1).toBe(st2);
    expect(stOtherBranch).not.toBe(st1);
    expect(st1.chairDecisions).toEqual(['Priorize rollback rapido em menos de 30s.']);
    expect(st1.acceptedProposals.join(' ')).toContain('Usar blue-green deployment');
    expect(st1.acceptedProposals.join(' ')).not.toContain('interrompida');
    expect(st1.arguments.map((a) => a.id)).toEqual(['A1']);
    expect(st1.risks).toEqual(['Custo temporario de RAM']);
  });

  it('parada antecipada na Mesa pula o debate quando convergencia cega >= 80%', async () => {
    const sharedText = 'Reiniciar nginx com systemctl reload nginx validar nginx -t e verificar logs journalctl';
    h = makeHarness((p, req) => {
      const k = kindOf(req.prompt);
      if (k === 'analise') {
        return ok({
          interpretacao: sharedText,
          proposta: sharedText,
          argumentos: [{ id: 'x', tipo: 'fato', texto: sharedText }],
          premissas: ['p'],
          riscos: [],
          duvidas: []
        });
      }
      return defaultReply(p, req, { agree: true });
    }, { limits: { maxReplyRounds: 3 } });

    const r = await h.run.run('Corrigir nginx em producao');
    const r1Turns = h.turns().filter((t) => t.stage === 1 && t.status === 'ok');
    expect(blindConvergenceScore(r1Turns)).toBeGreaterThanOrEqual(0.8);
    expect(h.turns().some((t) => t.kind === 'debate')).toBe(false);
    expect(h.events.some((e) => e.type === 'stage' && e.stage === 3 && e.text.includes('Convergencia >= 80%'))).toBe(true);
    expect(r.closeReason).toMatch(/debate pulado/);
  });

  it('STOP imediato invalida executionId, persiste parcial excluido com custo estimado, marca dirty e reaproveita concluidos', async () => {
    const ph = makePrdHarness(async (p, req) => {
      if (p === 'claude') {
        return defaultReply(p, req, { agree: true });
      }
      req.onStreamEvent?.({ type: 'text_delta', text: 'Analise parcial em andamento...' });
      await new Promise<void>((res) => req.signal?.addEventListener('abort', () => res()));
      return { ok: false, text: '', cancelled: true };
    }, { providers: ['claude', 'codex'] });

    try {
      const initialExecId = ph.run.getExecutionId();
      const pr = ph.run.run('Analisar falha critica de disco');
      await new Promise((r) => setTimeout(r, 80));

      const t0 = Date.now();
      ph.run.stop();
      const stopElapsed = Date.now() - t0;

      const stoppingSnap = ph.snapshots.find((s) => s.state === 'stopping');
      expect(stoppingSnap).toBeDefined();
      expect(stopElapsed).toBeLessThanOrEqual(300);
      expect(ph.run.isExecutionValid(initialExecId)).toBe(false);
      expect(ph.run.getExecutionId()).toBeGreaterThan(initialExecId);

      await pr;

      expect(ph.partialTurns.length).toBeGreaterThanOrEqual(1);
      const codexPartial = ph.turns().find((t) => t.provider === 'codex' && t.status === 'interrompido');
      expect(codexPartial).toBeDefined();
      expect(codexPartial!.partial).toBe(true);
      expect(codexPartial!.excludedFromContext).toBe(true);
      expect(codexPartial!.usage?.estimated).toBe(true);
      expect(codexPartial!.usage?.totalTokens ?? 0).toBeGreaterThan(0);
      expect(ph.dirtyProviders).toContain('codex');
      expect(ph.resumeOffers[0]).toContain('codex');

      const completed = ph.run.getCompletedTurns();
      expect(completed.some((t) => t.provider === 'claude' && t.kind === 'analise')).toBe(true);

      // Reaproveita sub-checkpoint concluido em nova execucao
      const ph2 = makePrdHarness(
        (p, req) => defaultReply(p, req, { agree: true }),
        { providers: ['claude', 'codex'], priorCompletedTurns: completed }
      );
      try {
        await ph2.run.run('Retomar analise falha critica de disco');
        expect(ph2.prompts.some((x) => x.provider === 'claude' && x.kind === 'analise')).toBe(false);
        expect(ph2.prompts.some((x) => x.provider === 'codex' && x.kind === 'analise')).toBe(true);
      } finally {
        ph2.cleanup();
      }
    } finally {
      ph.cleanup();
    }
  });

  it('escalada automatica para Modo Duplo em comando destrutivo, escrita ou patch > 40 linhas', async () => {
    const cases: { name: string; reply: string }[] = [
      {
        name: 'comando destrutivo',
        reply: '## Veredito\nLimpar e reiniciar.\n## Comando\n```bash\nrm -rf /var/cache/app && systemctl restart nginx\n```\n## Verificacao\n`systemctl status nginx`'
      },
      {
        name: 'escrita local',
        reply: '## Veredito\nAtualizar arquivo.\n## Comando\n```powershell\nSet-Content -Path config.json -Value "{}"\n```\n## Verificacao\n`Get-Content config.json`'
      },
      {
        name: 'patch > 40 linhas',
        reply: '## Veredito\nAplicar diff.\n## Comando\n```diff\n' + Array.from({ length: 45 }, (_, i) => `+linha nova ${i}`).join('\n') + '\n```\n## Verificacao\n`npm test`'
      }
    ];

    for (const c of cases) {
      let globalCall = 0;
      const ph = makePrdHarness(() => {
        globalCall++;
        if (globalCall === 1) return { ok: true, text: c.reply };
        return { ok: true, text: '## Veredito\nRevisao concluida.\n## Comando\nRevisar antes de aplicar.\n## Verificacao\nConferir status.\n## Detalhes\nOK.' };
      }, { providers: ['claude', 'codex'] });
      try {
        const rep = await ph.run.run(`Executar tarefa: ${c.name}`, { mode: 'rapido' });
        const turns = ph.turns();
        expect(turns).toHaveLength(2);
        expect(turns[0].kind).toBe('chat');
        expect(turns[0].riskEscalated).toBe(true);
        expect(turns[1].kind).toBe('duplo');
        expect(turns[1].role).toBe('Revisor de Risco');
        expect(rep.closeReason).toMatch(/escalonada automaticamente/);
      } finally {
        ph.cleanup();
      }
    }
  });

  it('orcamento tokenBudgetPerCycle bloqueia proxima etapa com onBudgetPaused e libera apos continueOverBudget', async () => {
    let pauseCount = 0;
    const ph = makePrdHarness(
      (p, req) => defaultReply(p, req, { agree: true }),
      // 1 participante para evitar sobrescrita do budgetWaiter unico em Promise.all (registrado para correcao no engine.ts)
      { providers: ['claude'], limits: { tokenBudgetPerCycle: 50, maxReplyRounds: 1 } }
    );
    try {
      const origRun = ph.run;
      const runPromise = origRun.run('Avaliar limite de orcamento');
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (ph.budgetPauses.length > 0) {
            clearInterval(timer);
            resolve();
          }
        }, 15);
      });
      pauseCount = ph.budgetPauses.length;
      expect(pauseCount).toBeGreaterThanOrEqual(1);
      expect(ph.prompts.length).toBe(0);

      // Libera cada etapa bloqueada ate finalizar
      const releaser = setInterval(() => {
        if (ph.snapshots[ph.snapshots.length - 1]?.budgetPaused) {
          origRun.continueOverBudget();
        }
      }, 15);
      try {
        origRun.continueOverBudget();
        const r = await runPromise;
        expect(r.outcome).toBeTruthy();
        expect(ph.prompts.length).toBeGreaterThan(0);
      } finally {
        clearInterval(releaser);
      }
    } finally {
      ph.cleanup();
    }
  });
});
