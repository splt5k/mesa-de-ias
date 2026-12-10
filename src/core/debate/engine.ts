import { randomUUID } from 'node:crypto';
import {
  PROVIDER_LABEL,
  type AcaoProposta, type AuditReport, type ChairEvent, type CycleMode, type Meeting, type MeetingEvent, type ParticipantConfig, type ParticipantRuntimeState,
  type ProviderCapabilities, type ProviderId, type ReportEvent, type Role, type RunSnapshot, type Stage, type StageKind, type StageEvent,
  type TerminalChunk, type Turn
} from '../../shared/types';
import type { InvokeRequest, InvokeResult } from '../providers/types';
import type { BuiltContext } from '../context/store';
import { activeSorted, letterOf } from './anonymize';
import { evaluateRound, isEmptyAgreement } from './convergence';
import { buildPrompt, chatPrompt, narrativePrompt, REPAIR_PROMPT } from './prompts';
import { buildReport, stateForOutcome, type EndCause } from './report';
import { parseStructured, schemaFor } from './schemas';

export interface EngineDeps {
  meeting(): Meeting;
  setMeeting(patch: Partial<Meeting>): void;
  invoke(provider: ProviderId, req: InvokeRequest): Promise<InvokeResult>;
  capabilities(provider: ProviderId): ProviderCapabilities;
  contextFor(provider: ProviderId, opts: { budgetChars: number; supportsImages: boolean; delivered: Set<string>; first: boolean }): BuiltContext;
  appendEvent(e: MeetingEvent): void;
  emitRun(s: RunSnapshot): void;
  terminal(c: Omit<TerminalChunk, 'meetingId' | 'at'>): void;
  proposeActions(cycle: number, proposedBy: string, actions: AcaoProposta[]): void;
  resourcesDigest(): Promise<string>;
  actionsDigest(): string;
  historyDigest?(): string;
  /** gera automaticamente o Veredito Final consolidado na Etapa 6 */
  autoVerdict?: boolean;
  notify?(title: string, body: string): void;
  now?(): number;
  /** intervalo de atualização do cronômetro (ms); 0 desliga (testes) */
  tickMs?: number;
}

class StopSignal extends Error {}
class LimitSignal extends Error {}

const ROLE: Record<StageKind, Role> = { analise: 'Analista', debate: 'Debatedor', advogado: 'Advogado do Diabo', revisao: 'Revisor', chat: 'Resposta' };

const CASUAL_RE = /^(oi+|ol[aá]+|opa+|e\s*a[ií]|fala+|salve+|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|blz|beleza|hello|hi|hey|teste|testando|valeu|obrigad[oa]|ok|certo|entendi|show|top)(\s+(pessoal|galera|gente|time|mesa|tudo\s+bem|a[ií]|mano|doido))?[\s!?.,]*$/i;

/** Detecta saudações ou mensagens casuais curtas sem anexos para evitar gastar 6 etapas de debate à toa. */
export function isCasualMessage(text: string, hasAttachments = false): boolean {
  if (hasAttachments) return false;
  const clean = text.trim();
  return clean.length > 0 && clean.length <= 50 && CASUAL_RE.test(clean);
}
const STAGE_NAME: Record<Stage, string> = {
  1: 'Etapa 1 — Análise independente (rodada cega)',
  2: 'Etapa 2 — Revelação simultânea',
  3: 'Etapa 3 — Debate e réplica',
  4: 'Etapa 4 — Advogado do Diabo',
  5: 'Etapa 5 — Revisão independente',
  6: 'Etapa 6 — Conclusão e relatório auditável'
};

export class DebateRun {
  private paused = false;
  private stopped = false;
  private waiters: (() => void)[] = [];
  private stepAbort = new AbortController();
  private turns: Turn[] = [];
  private persisted = new Set<string>();
  private blindHold = false;
  private pendingDirectives: string[] = [];
  private cycleDirectives: string[] = [];
  private delivered = new Map<ProviderId, Set<string>>();
  private states = new Map<ProviderId, { state: ParticipantRuntimeState; role: Role | ''; startedAt: number }>();
  private stage: Stage | 0 = 0;
  private round = 0;
  private cycle = 0;
  private startedAt = 0;
  private running = false;
  private seenRisks = new Set<string>();

  constructor(private d: EngineDeps) {}

  private now() {
    return this.d.now ? this.d.now() : Date.now();
  }
  isRunning() {
    return this.running;
  }
  isPaused() {
    return this.paused;
  }

  // ------------------------------------------------------------- controles
  pause() {
    if (!this.running || this.paused) return;
    this.paused = true;
    this.stepAbort.abort(); // mata a árvore de processos em andamento
    this.emit();
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.releaseWaiters();
    this.emit();
  }
  stop() {
    if (!this.running) return;
    this.stopped = true;
    this.stepAbort.abort();
    this.releaseWaiters();
  }
  /** Diretriz do Presidente: registrada em destaque e injetada na próxima rodada. */
  addDirective(text: string) {
    const ev: ChairEvent = { id: randomUUID(), type: 'chair', cycle: this.cycle, kind: 'diretriz', text, at: new Date(this.now()).toISOString(), attachments: [] };
    this.d.appendEvent(ev);
    this.pendingDirectives.push(text);
  }
  private releaseWaiters() {
    const w = this.waiters.splice(0);
    w.forEach((f) => f());
  }
  private async gate() {
    while (this.paused && !this.stopped) await new Promise<void>((r) => this.waiters.push(r));
    if (this.stopped) throw new StopSignal();
    const lim = this.d.meeting().limits.cycleTimeoutSec;
    if (lim > 0 && this.now() - this.startedAt > lim * 1000) throw new LimitSignal(`Tempo total do ciclo excedido (${lim}s)`);
  }

  // ------------------------------------------------------------- estado
  private snapshot(): RunSnapshot {
    const m = this.d.meeting();
    const n = this.now();
    return {
      meetingId: m.id, running: this.running, paused: this.paused, stage: this.stage, round: this.round, cycle: this.cycle,
      startedAt: this.startedAt ? new Date(this.startedAt).toISOString() : '',
      participants: activeSorted(m.participants).map((p) => {
        const s = this.states.get(p.provider);
        return { label: p.label, provider: p.provider, state: s?.state ?? 'Aguardando', role: s?.role ?? '', elapsedMs: s?.state === 'Analisando' ? n - s.startedAt : 0 };
      })
    };
  }
  private emit() {
    this.d.emitRun(this.snapshot());
  }
  private setState(p: ProviderId, state: ParticipantRuntimeState, role: Role | '') {
    this.states.set(p, { state, role, startedAt: this.now() });
    this.emit();
  }
  private persist(e: MeetingEvent) {
    this.d.appendEvent(e);
    this.persisted.add(e.id);
  }
  private stageEvent(stage: Stage, round: number, text?: string) {
    this.stage = stage;
    this.round = round;
    const ev: StageEvent = { id: randomUUID(), type: 'stage', cycle: this.cycle, stage, round, text: text ?? STAGE_NAME[stage] + (round ? ` — rodada ${round}` : ''), at: new Date(this.now()).toISOString() };
    this.persist(ev);
    this.emit();
  }
  private flushBlind() {
    this.blindHold = false;
    for (const t of this.turns) if (!this.persisted.has(t.id)) this.persist(t);
  }

  // ------------------------------------------------------------- execução
  async run(pauta: string, opts: { attachmentNames?: string[]; mode?: CycleMode } = {}): Promise<AuditReport> {
    if (this.running) throw new Error('Já existe um ciclo em execução nesta reunião.');
    const m0 = this.d.meeting();
    const active0 = activeSorted(m0.participants);
    if (!active0.length) throw new Error('Nenhum participante ativo. Ative ao menos um provedor conectado.');
    this.running = true;
    this.cycle = m0.cycleCount + 1;
    this.startedAt = this.now();
    this.d.setMeeting({ cycleCount: this.cycle, state: 'Em andamento', closeReason: '' });
    const attNames = opts.attachmentNames ?? [];
    this.d.appendEvent({ id: randomUUID(), type: 'chair', cycle: this.cycle, kind: 'pauta', text: pauta, at: new Date(this.startedAt).toISOString(), attachments: attNames } as ChairEvent);
    this.pendingDirectives = [];

    const quickMode = opts.mode === 'rapido' || isCasualMessage(pauta, attNames.length > 0);
    if (quickMode) return this.runQuickChat(pauta, active0, opts.mode === 'rapido');

    const individual = active0.length === 1;
    let alive = active0;
    let cause: EndCause = 'completo';
    let causeDetail = 'Todas as etapas concluídas.';
    let rounds = 0;
    const tick = this.d.tickMs === 0 ? null : setInterval(() => this.emit(), this.d.tickMs ?? 1000);
    (tick as unknown as { unref?: () => void } | null)?.unref?.();
    this.emit();
    try {
      // Etapa 1 — rodada cega
      this.blindHold = true;
      this.stageEvent(1, 0);
      await this.step(1, 0, 'analise', alive, pauta);
      alive = alive.filter((p) => this.turns.some((t) => t.stage === 1 && t.provider === p.provider && t.status === 'ok'));
      // Etapa 2 — revelação simultânea
      this.flushBlind();
      this.stageEvent(2, 0);
      if (!alive.length) {
        cause = 'falha';
        causeDetail = 'Todos os participantes falharam na análise independente.';
      } else if (individual) {
        this.stageEvent(4, 1, 'Etapa 4 — Autocrítica (modo reduzido: 1 participante)');
        await this.step(4, 1, 'advogado', alive, pauta);
        rounds = 1;
      } else if (alive.length < 2) {
        this.stageEvent(4, 1, 'Etapa 4 — Autocrítica (demais participantes atingiram limite ou falharam)');
        await this.step(4, 1, 'advogado', alive, pauta);
        rounds = 1;
        cause = 'completo';
        causeDetail = 'Concluído com o participante restante após falha/limite dos demais.';
      } else {
        const max = this.d.meeting().limits.maxReplyRounds;
        let streak = 0;
        let prevDebate: Turn[] = [];
        for (let r = 1; r <= max; r++) {
          await this.gate();
          rounds = r;
          this.stageEvent(3, r);
          const deb = await this.step(3, r, 'debate', alive, pauta);
          alive = alive.filter((p) => this.turns.some((t) => t.stage === 3 && t.round === r && t.provider === p.provider && t.status === 'ok'));
          if (alive.length === 0) {
            cause = 'falha';
            causeDetail = `Todos os participantes falharam ou atingiram limite na rodada ${r}.`;
            break;
          }
          if (alive.length < 2) {
            cause = 'completo';
            causeDetail = `Participante(s) removido(s) por limite/erro na rodada ${r}; concluindo revisão com o restante.`;
            break;
          }
          // Etapa 4 — Advogado do Diabo rotativo (por ciclo e rodada)
          const devil = alive[(this.cycle - 1 + r - 1) % alive.length];
          this.stageEvent(4, r, `${STAGE_NAME[4]} — rodada ${r}: ${devil.label}`);
          const dv = await this.step(4, r, 'advogado', [devil], pauta);
          if (dv.length && dv.every((t) => t.status !== 'ok')) {
            alive = alive.filter((p) => p.provider !== devil.provider);
            if (alive.length < 2) {
              cause = alive.length ? 'completo' : 'falha';
              causeDetail = alive.length
                ? `${PROVIDER_LABEL[devil.provider]} atingiu limite/erro na rodada ${r} e saiu; concluindo revisão com o restante.`
                : `Todos os participantes falharam ou atingiram limite na rodada ${r}.`;
              break;
            }
          }
          const prog = evaluateRound([...deb, ...dv], prevDebate, this.seenRisks);
          prevDebate = deb;
          streak = prog.progress ? 0 : streak + 1;
          if (streak >= 2) {
            cause = 'estagnacao';
            causeDetail = `Estagnação detectada: 2 rodadas consecutivas sem avanço (rodadas ${r - 1} e ${r}). Último critério: ${prog.reason}`;
            break;
          }
          if (r === max) {
            cause = 'limite_rodadas';
            causeDetail = `Limite de ${max} rodada(s) de réplica atingido.`;
          }
        }
      }
      if (cause !== 'falha' || alive.length >= 1) {
        await this.gate();
        this.stageEvent(5, 0);
        await this.step(5, 0, 'revisao', alive, pauta);
      }
    } catch (e) {
      if (e instanceof StopSignal) {
        cause = 'manual';
        causeDetail = 'Encerrado manualmente pelo Presidente da Mesa.';
      } else if (e instanceof LimitSignal) {
        cause = 'limite_tempo';
        causeDetail = e.message;
      } else {
        cause = 'falha';
        causeDetail = `Erro interno do motor: ${(e as Error).message}`;
      }
    } finally {
      if (tick) clearInterval(tick);
    }
    // Etapa 6 — conclusão (determinística + veredito executivo automático)
    this.flushBlind();
    this.stageEvent(6, 0);
    const meeting = this.d.meeting();
    const report = buildReport({ meeting, cycle: this.cycle, turns: this.turns, cause, causeDetail, rounds, individualMode: individual });
    let narrative: ReportEvent['narrative'] = null;
    if (this.d.autoVerdict && cause !== 'manual') {
      const okProviders = new Set(this.turns.filter((t) => t.status === 'ok').map((t) => t.provider));
      const candidates = activeSorted(meeting.participants).filter((p) => okProviders.has(p.provider));
      const chosen = candidates.find((p) => p.provider === meeting.reporter) ?? candidates[0];
      if (chosen) {
        try {
          this.setState(chosen.provider, 'Analisando', 'Revisor');
          narrative = await generateNarrative(
            (p, req) => this.d.invoke(p, req),
            chosen.provider,
            chosen.model,
            report,
            Math.min(120_000, meeting.limits.perReplyTimeoutSec * 1000),
            pauta
          );
          this.setState(chosen.provider, 'Respondido', 'Revisor');
        } catch {
          this.setState(chosen.provider, 'Respondido', 'Revisor');
        }
      }
    }
    const ev: ReportEvent = { id: randomUUID(), type: 'report', cycle: this.cycle, at: new Date(this.now()).toISOString(), report, narrative };
    this.persist(ev);
    const hasFail = this.turns.some((t) => t.status === 'erro' || t.status === 'timeout');
    this.d.setMeeting({ state: stateForOutcome(report.outcome, hasFail), closeReason: causeDetail });
    this.running = false;
    this.paused = false;
    this.stage = 0;
    this.emit();
    this.d.notify?.('Mesa de IAs', `Ciclo ${this.cycle} concluído: ${report.outcome}`);
    return report;
  }

  /** Modo conversa rápida (ou saudação curta): saudação responde em paralelo; conversa real responde em fila para uma IA ler e complementar a anterior. */
  private async runQuickChat(pauta: string, active0: ParticipantConfig[], explicitQuick: boolean): Promise<AuditReport> {
    let cause: EndCause = 'completo';
    let causeDetail = explicitQuick ? 'Resposta direta (modo conversa).' : 'Mensagem curta respondida diretamente (sem rodadas de debate).';
    const tick = this.d.tickMs === 0 ? null : setInterval(() => this.emit(), this.d.tickMs ?? 1000);
    (tick as unknown as { unref?: () => void } | null)?.unref?.();
    this.stage = 1;
    this.round = 0;
    this.emit();
    const sequential = explicitQuick && !isCasualMessage(pauta, false) && active0.length > 1;
    try {
      this.stepAbort = new AbortController();
      const signal = this.stepAbort.signal;
      if (sequential) {
        const prevReplies: string[] = [];
        for (const p of active0) {
          await this.gate();
          this.setState(p.provider, 'Analisando', 'Resposta');
          const t = await this.callChat(p, pauta, signal, prevReplies.join('\n\n'));
          if (!t) break;
          this.turns.push(t);
          this.setState(t.provider, t.status === 'ok' ? 'Respondido' : 'Erro/Timeout', 'Resposta');
          this.persist(t);
          if (t.status === 'ok' && t.raw) prevReplies.push(`[${PROVIDER_LABEL[t.provider]}]\n${t.raw.slice(0, 4000)}`);
        }
      } else {
        for (const p of active0) this.setState(p.provider, 'Analisando', 'Resposta');
        const results = await Promise.all(active0.map((p) => this.callChat(p, pauta, signal, '')));
        for (const t of results) {
          if (!t) continue;
          this.turns.push(t);
          this.setState(t.provider, t.status === 'ok' ? 'Respondido' : 'Erro/Timeout', 'Resposta');
          this.persist(t);
        }
      }
      if (this.stopped) {
        cause = 'manual';
        causeDetail = 'Encerrado manualmente pelo Presidente da Mesa.';
      }
    } catch (e) {
      if (e instanceof StopSignal) {
        cause = 'manual';
        causeDetail = 'Encerrado manualmente pelo Presidente da Mesa.';
      } else {
        cause = 'falha';
        causeDetail = `Erro interno do motor: ${(e as Error).message}`;
      }
    } finally {
      if (tick) clearInterval(tick);
    }
    const meeting = this.d.meeting();
    const report = buildReport({ meeting, cycle: this.cycle, turns: this.turns, cause, causeDetail, rounds: 0, individualMode: active0.length === 1 });
    const hasFail = this.turns.some((t) => t.status === 'erro' || t.status === 'timeout');
    this.d.setMeeting({ state: hasFail ? 'Encerrada com falha parcial' : cause === 'manual' ? 'Encerrada manualmente' : 'Concluída', closeReason: causeDetail });
    this.running = false;
    this.paused = false;
    this.stage = 0;
    this.emit();
    return report;
  }

  private async callChat(p: ParticipantConfig, pauta: string, signal: AbortSignal, roundReplies: string): Promise<Turn | null> {
    const m = this.d.meeting();
    const caps = this.d.capabilities(p.provider);
    const delivered = this.delivered.get(p.provider) ?? new Set<string>();
    this.delivered.set(p.provider, delivered);
    const ctx = this.d.contextFor(p.provider, { budgetChars: m.limits.contextCharBudget, supportsImages: caps.images, delivered, first: true });
    for (const f of ctx.sentFiles) if (f.status !== 'nao_enviado') delivered.add(f.itemId);
    const prompt = chatPrompt({
      pauta,
      contextText: ctx.text,
      contextNotes: ctx.notes,
      resourcesDigest: await this.d.resourcesDigest(),
      history: this.d.historyDigest?.() ?? '',
      roundReplies
    });
    const started = this.now();
    const base = (over: Partial<Turn>): Turn => ({
      id: randomUUID(), type: 'turn', cycle: this.cycle, round: 0, stage: 1, kind: 'chat', provider: p.provider, model: p.model || 'padrão da CLI', label: p.label, role: 'Resposta',
      status: 'ok', error: '', raw: '', structured: null, parseWarning: '', startedAt: new Date(started).toISOString(), durationMs: this.now() - started,
      sentFiles: ctx.sentFiles, imageNotice: ctx.imageNotice, ...over
    });
    const r = await this.d.invoke(p.provider, {
      prompt, model: p.model, effort: caps.effort ? p.effort : '', images: ctx.images, timeoutMs: m.limits.perReplyTimeoutSec * 1000, signal,
      onData: (stream, t) => this.d.terminal({ source: p.label, provider: p.provider, stream, text: t })
    });
    if (r.cancelled || signal.aborted) return null;
    if (!r.ok) return base({ status: r.timedOut ? 'timeout' : 'erro', error: r.error ?? 'falha', raw: r.text ?? '', durationMs: this.now() - started });
    return base({ raw: r.text.trim(), durationMs: this.now() - started, usage: r.usage });
  }

  // ------------------------------------------------------------- etapas
  private isDone(stage: Stage, round: number, kind: StageKind, p: ParticipantConfig) {
    return this.turns.some((t) => t.stage === stage && t.round === round && t.kind === kind && t.provider === p.provider && t.cycle === this.cycle);
  }

  private async step(stage: Stage, round: number, kind: StageKind, parts: ParticipantConfig[], pauta: string): Promise<Turn[]> {
    this.cycleDirectives = [...this.cycleDirectives, ...this.pendingDirectives.splice(0)];
    const stepDirectives = this.cycleDirectives;
    for (;;) {
      await this.gate();
      const pending = parts.filter((p) => !this.isDone(stage, round, kind, p));
      if (!pending.length) break;
      this.stepAbort = new AbortController();
      const signal = this.stepAbort.signal;
      for (const p of pending) this.setState(p.provider, 'Analisando', ROLE[kind]);
      const results = await Promise.all(pending.map((p) => this.call(p, stage, round, kind, pauta, stepDirectives, signal)));
      let interrupted = false;
      results.forEach((t, i) => {
        if (!t) {
          interrupted = true;
          this.setState(pending[i].provider, 'Aguardando', ROLE[kind]);
          return;
        }
        this.turns.push(t);
        if (t.status === 'ok') this.afterTurn(t);
        this.setState(t.provider, t.status === 'ok' ? 'Respondido' : 'Erro/Timeout', t.role);
        if (!(this.blindHold && stage === 1)) this.persist(t);
      });
      if (!interrupted) break;
      if (this.stopped) throw new StopSignal();
      // pausado: o gate() do próximo loop aguarda a retomada e refaz só quem faltou
    }
    return this.turns.filter((t) => t.cycle === this.cycle && t.stage === stage && t.round === round && t.kind === kind);
  }

  private afterTurn(t: Turn) {
    if (t.kind === 'debate' || t.kind === 'advogado') {
      const ints = (t.structured as { interacoes?: { texto: string }[] } | null)?.interacoes ?? [];
      const e = ints.filter((i) => isEmptyAgreement(i.texto)).length;
      if (e) t.parseWarning = [t.parseWarning, `${e} interação(ões) de concordância vazia sinalizada(s) como sem avanço.`].filter(Boolean).join(' ');
    }
    const s = t.structured as { acoes_propostas?: AcaoProposta[] } | null;
    const acoes = s?.acoes_propostas ?? [];
    if (!acoes.length) return;
    const m = this.d.meeting();
    if (m.permission === 'acao_autorizada') this.d.proposeActions(this.cycle, `${t.label} · ${PROVIDER_LABEL[t.provider]}`, acoes);
    else t.parseWarning = [t.parseWarning, `${acoes.length} ação(ões) proposta(s) ignorada(s): reunião em modo Somente leitura.`].filter(Boolean).join(' ');
  }

  private visibleFor(kind: StageKind, p: ParticipantConfig, round: number, individual: boolean): { others: Turn[]; own: Turn[] } {
    const ok = this.turns.filter((t) => t.cycle === this.cycle && t.status === 'ok');
    const mine = (t: Turn) => t.provider === p.provider;
    const own = ok.filter(mine);
    if (kind === 'analise') return { others: [], own: [] };
    const r1 = ok.filter((t) => t.kind === 'analise');
    let others: Turn[];
    if (kind === 'debate') {
      const prev = ok.filter((t) => (t.kind === 'debate' || t.kind === 'advogado') && t.round === round - 1 && !mine(t));
      others = [...r1.filter((t) => !mine(t)), ...prev];
    } else if (kind === 'advogado') {
      others = individual ? r1 : [...r1, ...ok.filter((t) => t.kind === 'debate' && t.round === round)];
    } else {
      others = ok.filter((t) => (t.kind === 'analise' || t.kind === 'debate' || t.kind === 'advogado') && !mine(t));
    }
    // limita o tamanho: descarta as mais antigas
    let total = 0;
    const kept: Turn[] = [];
    for (const t of [...others].reverse()) {
      total += (t.raw || '').length;
      if (total > 90_000) break;
      kept.unshift(t);
    }
    return { others: kept, own: own.filter((t) => t.kind !== kind || t.round !== round) };
  }

  private async call(p: ParticipantConfig, stage: Stage, round: number, kind: StageKind, pauta: string, directives: string[], signal: AbortSignal): Promise<Turn | null> {
    const m = this.d.meeting();
    const caps = this.d.capabilities(p.provider);
    const delivered = this.delivered.get(p.provider) ?? new Set<string>();
    this.delivered.set(p.provider, delivered);
    const ctx = this.d.contextFor(p.provider, { budgetChars: m.limits.contextCharBudget, supportsImages: caps.images, delivered, first: stage === 1 });
    for (const f of ctx.sentFiles) if (f.status !== 'nao_enviado') delivered.add(f.itemId);
    const withActions = m.permission === 'acao_autorizada';
    const individual = activeSorted(m.participants).length === 1;
    const vis = this.visibleFor(kind, p, round, individual);
    const prompt = buildPrompt({
      kind, label: p.label, letter: letterOf(p.label), allLabels: activeSorted(m.participants).map((x) => x.label), cycle: this.cycle, round, pauta, directives,
      contextText: ctx.text, contextNotes: ctx.notes, others: vis.others, own: vis.own, actions: withActions,
      resourcesDigest: await this.d.resourcesDigest(), actionsDigest: this.d.actionsDigest(),
      history: this.d.historyDigest?.() ?? '',
      individual
    });
    const schema = schemaFor(kind, withActions);
    const started = this.now();
    const base = (over: Partial<Turn>): Turn => ({
      id: randomUUID(), type: 'turn', cycle: this.cycle, round, stage, kind, provider: p.provider, model: p.model || 'padrão da CLI', label: p.label, role: ROLE[kind],
      status: 'ok', error: '', raw: '', structured: null, parseWarning: '', startedAt: new Date(started).toISOString(), durationMs: this.now() - started,
      sentFiles: ctx.sentFiles, imageNotice: ctx.imageNotice, ...over
    });
    const req = (text: string): InvokeRequest => ({
      prompt: text, model: p.model, effort: caps.effort ? p.effort : '', images: ctx.images, schema: caps.structuredOutput ? schema : undefined, timeoutMs: m.limits.perReplyTimeoutSec * 1000, signal,
      onData: (stream, t) => this.d.terminal({ source: p.label, provider: p.provider, stream, text: t })
    });
    let r = await this.d.invoke(p.provider, req(prompt));
    if (r.cancelled || signal.aborted) return null;
    if (!r.ok) return base({ status: r.timedOut ? 'timeout' : 'erro', error: r.error ?? 'falha', raw: r.text ?? '', durationMs: this.now() - started });
    let parsed = parseStructured(kind, r.text, letterOf(p.label));
    let warning = '';
    if (!parsed.structured) {
      // 1 tentativa automática de correção de formato
      const fix = await this.d.invoke(p.provider, req(REPAIR_PROMPT(parsed.errors, kind, withActions) + r.text.slice(0, 20_000)));
      if (fix.cancelled || signal.aborted) return null;
      if (fix.ok) {
        const again = parseStructured(kind, fix.text, letterOf(p.label));
        if (again.structured) {
          parsed = again;
          r = fix;
          warning = 'Formato corrigido automaticamente após 1 nova tentativa.';
        }
      }
      if (!parsed.structured) warning = `Resposta fora do esquema JSON (${parsed.errors.join('; ')}); texto bruto preservado e não contabilizado na análise estruturada.`;
    }
    return base({ raw: r.text, structured: parsed.structured, parseWarning: warning, durationMs: this.now() - started, usage: r.usage });
  }

  /** Todos os turns do ciclo (para testes e relatórios). */
  getTurns(): Turn[] {
    return [...this.turns];
  }
}

/** Síntese narrativa opcional: rotulada, nunca altera os registros originais. */
export async function generateNarrative(
  invoke: (provider: ProviderId, req: InvokeRequest) => Promise<InvokeResult>,
  provider: ProviderId, model: string, report: AuditReport, timeoutMs: number, pauta = ''
): Promise<{ by: string; text: string }> {
  const r = await invoke(provider, { prompt: narrativePrompt(JSON.stringify(report), pauta), model, effort: '', images: [], timeoutMs });
  if (!r.ok) throw new Error(r.error ?? 'Falha ao gerar a síntese narrativa');
  return { by: `${PROVIDER_LABEL[provider]}${model ? ` / ${model}` : ''}`, text: r.text.trim() };
}
