import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROVIDER_IDS, type Meeting, type MeetingEvent, type MeetingLimits, type MeetingSummary, type ParticipantConfig, type ProviderId } from '../../shared/types';
import { appendJsonl, readJson, readJsonl, writeJsonAtomic, writeJsonlAtomic } from '../storage/atomic';
import { assignLabels } from '../debate/anonymize';
import { ContextStore } from '../context/store';
import { ActionManager } from '../actions/manager';

export interface RepoDefaults {
  limits: MeetingLimits;
  /** participantes iniciais (provedor → modelo/esforço/enabled) */
  participants(): Pick<ParticipantConfig, 'provider' | 'enabled' | 'model' | 'effort'>[];
}

export class MeetingRepo {
  private ctx = new Map<string, ContextStore>();
  private act = new Map<string, ActionManager>();
  constructor(private dir: string, private defaults: RepoDefaults) {
    mkdirSync(dir, { recursive: true });
  }
  meetingDir(id: string) {
    if (!/^[\w-]+$/.test(id)) throw new Error('Identificador de reunião inválido.');
    return join(this.dir, id);
  }
  private file(id: string) {
    return join(this.meetingDir(id), 'meeting.json');
  }

  list(): MeetingSummary[] {
    if (!existsSync(this.dir)) return [];
    const out: MeetingSummary[] = [];
    for (const d of readdirSync(this.dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const m = readJson<Meeting | null>(join(this.dir, d.name, 'meeting.json'), null);
      if (m) out.push({ id: m.id, name: m.name, state: m.state, pinned: m.pinned, archived: m.archived, updatedAt: m.updatedAt, workspaceRoot: m.workspaceRoot ?? '' });
    }
    return out.sort((a, b) => (a.pinned === b.pinned ? b.updatedAt.localeCompare(a.updatedAt) : a.pinned ? -1 : 1));
  }

  get(id: string): Meeting {
    const m = readJson<Meeting | null>(this.file(id), null);
    if (!m) throw new Error('Reunião não encontrada.');
    return m;
  }

  create(input: { name: string; subject: string; copyFrom?: string; workspaceRoot?: string }): Meeting {
    const id = randomUUID();
    const now = new Date().toISOString();
    const src = input.copyFrom ? this.get(input.copyFrom) : null;
    const labels = assignLabels(id, PROVIDER_IDS);
    const base = src
      ? src.participants.map((p) => ({ provider: p.provider, enabled: p.enabled, model: p.model, effort: p.effort }))
      : this.defaults.participants();
    const participants: ParticipantConfig[] = PROVIDER_IDS.map((pid) => {
      const b = base.find((x) => x.provider === pid) ?? { provider: pid, enabled: false, model: '', effort: '' as const };
      return { ...b, label: labels[pid] };
    });
    const m: Meeting = {
      id, name: input.name || 'Nova reunião', subject: input.subject, createdAt: now, updatedAt: now, state: 'Rascunho', pinned: false, archived: false,
      participants, limits: src ? { ...src.limits } : { ...this.defaults.limits }, permission: src?.permission ?? 'somente_leitura', reporter: src?.reporter ?? '',
      workspaceRoot: input.workspaceRoot ?? src?.workspaceRoot ?? '', cycleCount: 0, draft: '', closeReason: ''
    };
    mkdirSync(this.meetingDir(id), { recursive: true });
    writeJsonAtomic(this.file(id), m);
    return m;
  }

  update(id: string, patch: Partial<Meeting>): Meeting {
    const cur = this.get(id);
    const { id: _i, createdAt: _c, ...safe } = patch as Meeting;
    void _i; void _c;
    const next: Meeting = { ...cur, ...safe, updatedAt: new Date().toISOString() };
    if (patch.participants) {
      // rótulos anônimos são imutáveis na reunião
      next.participants = patch.participants.map((p) => ({ ...p, label: cur.participants.find((x) => x.provider === p.provider)?.label ?? p.label }));
    }
    if (patch.limits) next.limits = { ...cur.limits, ...patch.limits, maxReplyRounds: Math.min(10, Math.max(1, patch.limits.maxReplyRounds ?? cur.limits.maxReplyRounds)) };
    writeJsonAtomic(this.file(id), next);
    return next;
  }

  /** Atualização interna sem alterar `updatedAt` (ex.: rascunho). */
  save(m: Meeting) {
    writeJsonAtomic(this.file(m.id), m);
  }

  delete(id: string) {
    this.ctx.delete(id);
    this.act.delete(id);
    rmSync(this.meetingDir(id), { recursive: true, force: true });
  }

  appendEvent(id: string, e: MeetingEvent) {
    appendJsonl(join(this.meetingDir(id), 'events.jsonl'), e);
  }
  events(id: string): MeetingEvent[] {
    return readJsonl<MeetingEvent>(join(this.meetingDir(id), 'events.jsonl'));
  }

  /** Descarta o evento `eventId` e tudo que veio depois, voltando o histórico para aquele ponto. */
  rewindToEvent(id: string, eventId: string): { prevMode: 'debate' | 'rapido'; removed: number } {
    const all = this.events(id);
    const idx = all.findIndex((e) => e.id === eventId);
    if (idx < 0) throw new Error('Mensagem não encontrada no histórico.');
    const target = all[idx];
    const cycleEvents = all.slice(idx).filter((e) => e.cycle === target.cycle);
    const prevMode: 'debate' | 'rapido' = cycleEvents.some((e) => e.type === 'stage' || e.type === 'report') ? 'debate' : 'rapido';
    const kept = all.slice(0, idx);
    writeJsonlAtomic(join(this.meetingDir(id), 'events.jsonl'), kept);
    const cycleCount = kept.reduce((max, e) => Math.max(max, e.cycle), 0);
    const m = this.get(id);
    this.update(id, {
      cycleCount,
      state: kept.length > 0 ? 'Concluída' : 'Rascunho',
      closeReason: ''
    });
    void m;
    return { prevMode, removed: all.length - kept.length };
  }

  context(id: string): ContextStore {
    let c = this.ctx.get(id);
    if (!c) {
      c = new ContextStore(this.meetingDir(id), () => this.get(id).limits);
      this.ctx.set(id, c);
    }
    return c;
  }

  actions(id: string, root?: () => string): ActionManager {
    let a = this.act.get(id);
    if (!a) {
      a = new ActionManager(this.meetingDir(id), id, root ?? (() => this.get(id).workspaceRoot));
      this.act.set(id, a);
    }
    return a;
  }

  /** Reuniões que estavam em execução quando o app fechou. */
  recoverInterrupted(): string[] {
    const fixed: string[] = [];
    for (const s of this.list()) {
      if (s.state === 'Em andamento' || s.state === 'Pausada') {
        const m = this.get(s.id);
        m.state = 'Encerrada com falha parcial';
        m.closeReason = 'O aplicativo foi fechado durante a execução. Os resultados coletados foram preservados.';
        this.save(m);
        fixed.push(s.id);
      }
    }
    return fixed;
  }
}
export type { ProviderId };
