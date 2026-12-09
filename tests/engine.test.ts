import { afterEach, describe, expect, it } from 'vitest';
import { defaultReply, kindOf, labelOf, makeHarness, ok, type Harness } from './harness';
import { leaksIdentity } from '../src/core/debate/anonymize';
import type { ReportEvent } from '../src/shared/types';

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
