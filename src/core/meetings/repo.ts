import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PROVIDER_IDS,
  type BranchInfo,
  type Checkpoint,
  type Meeting,
  type MeetingEvent,
  type MeetingLimits,
  type MeetingSummary,
  type ParticipantConfig,
  type ProviderId
} from '../../shared/types';
import { appendJsonl, readJson, readJsonl, writeJsonAtomic, writeJsonlAtomic } from '../storage/atomic';
import { assignLabels } from '../debate/anonymize';
import { ContextStore } from '../context/store';
import { ActionManager } from '../actions/manager';

export const SCHEMA_VERSION = 2;

interface BranchMetaEntry {
  forkBeforeEventId: string | null;
  parentBranchId: string | null;
}
type BranchMetaMap = Record<string, BranchMetaEntry>;

export interface RepoDefaults {
  limits: MeetingLimits;
  /** participantes iniciais (provedor -> modelo/esforco/enabled) */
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
  private eventsFile(id: string) {
    return join(this.meetingDir(id), 'events.jsonl');
  }
  private checkpointsFile(id: string) {
    return join(this.meetingDir(id), 'checkpoints.json');
  }
  private branchMetaFile(id: string) {
    return join(this.meetingDir(id), 'branch-meta.json');
  }
  private readBranchMeta(id: string): BranchMetaMap {
    return readJson<BranchMetaMap>(this.branchMetaFile(id), {});
  }
  private saveBranchMeta(id: string, meta: BranchMetaMap): void {
    writeJsonAtomic(this.branchMetaFile(id), meta);
  }

  private ensureMigrated(id: string): Meeting | null {
    const mFile = this.file(id);
    if (!existsSync(mFile)) return null;
    const m = readJson<Meeting | null>(mFile, null);
    if (!m) return null;
    if (m.schemaVersion && m.schemaVersion >= SCHEMA_VERSION && m.activeBranchId) {
      return m;
    }

    const mBak = `${mFile}.bak`;
    if (!existsSync(mBak)) {
      copyFileSync(mFile, mBak);
    }

    const evFile = this.eventsFile(id);
    const evBak = `${evFile}.bak`;
    if (existsSync(evFile) && !existsSync(evBak)) {
      copyFileSync(evFile, evBak);
    }

    m.schemaVersion = SCHEMA_VERSION;
    m.activeBranchId = m.activeBranchId || 'main';
    m.stateVersion = m.stateVersion || 1;
    m.branches = m.branches?.length
      ? m.branches
      : [{ id: 'main', name: 'Principal', parentBranchId: null, forkCheckpointId: null, createdAt: m.createdAt }];

    const cpFile = this.checkpointsFile(id);
    if (!existsSync(cpFile)) {
      const evs = readJsonl<MeetingEvent>(evFile);
      const cps: Checkpoint[] = [];
      let prevCpId: string | null = null;
      for (const e of evs) {
        if (e.type === 'chair' && e.kind === 'pauta') {
          const cp: Checkpoint = {
            id: `cp-${e.id}`,
            parentId: prevCpId,
            branchId: e.branchId || 'main',
            cycle: e.cycle,
            eventId: e.id,
            userMsg: e.text,
            contextHash: '',
            providerSessionIds: {},
            actionIds: [],
            status: 'done',
            schemaVersion: SCHEMA_VERSION,
            createdAt: e.at || m.createdAt
          };
          cps.push(cp);
          prevCpId = cp.id;
        }
      }
      writeJsonAtomic(cpFile, cps);
    }

    writeJsonAtomic(mFile, m);
    return m;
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
    const m = this.ensureMigrated(id);
    if (!m) throw new Error('Reunião não encontrada.');
    return m;
  }

  activeBranchId(id: string): string {
    return this.get(id).activeBranchId || 'main';
  }

  stateVersion(id: string): number {
    return this.get(id).stateVersion ?? 1;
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
      id,
      name: input.name || 'Nova reunião',
      subject: input.subject,
      createdAt: now,
      updatedAt: now,
      state: 'Rascunho',
      pinned: false,
      archived: false,
      participants,
      limits: src ? { ...src.limits } : { ...this.defaults.limits },
      permission: src?.permission ?? 'somente_leitura',
      reporter: src?.reporter ?? '',
      workspaceRoot: input.workspaceRoot ?? src?.workspaceRoot ?? '',
      cycleCount: 0,
      draft: '',
      closeReason: '',
      schemaVersion: SCHEMA_VERSION,
      activeBranchId: 'main',
      stateVersion: 1,
      branches: [{ id: 'main', name: 'Principal', parentBranchId: null, forkCheckpointId: null, createdAt: now }]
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
      // rotulos anonimos sao imutaveis na reuniao
      next.participants = patch.participants.map((p) => ({ ...p, label: cur.participants.find((x) => x.provider === p.provider)?.label ?? p.label }));
    }
    if (patch.limits) next.limits = { ...cur.limits, ...patch.limits, maxReplyRounds: Math.min(10, Math.max(1, patch.limits.maxReplyRounds ?? cur.limits.maxReplyRounds)) };
    writeJsonAtomic(this.file(id), next);
    return next;
  }

  /** Atualizacao interna sem alterar `updatedAt` (ex.: rascunho). */
  save(m: Meeting) {
    writeJsonAtomic(this.file(m.id), m);
  }

  delete(id: string) {
    this.ctx.delete(id);
    this.act.delete(id);
    rmSync(this.meetingDir(id), { recursive: true, force: true });
  }

  checkpoints(id: string): Checkpoint[] {
    this.ensureMigrated(id);
    return readJson<Checkpoint[]>(this.checkpointsFile(id), []);
  }

  saveCheckpoints(id: string, cps: Checkpoint[]): void {
    writeJsonAtomic(this.checkpointsFile(id), cps);
  }

  createCheckpoint(
    id: string,
    cp: Omit<Checkpoint, 'schemaVersion' | 'createdAt'> & { schemaVersion?: number; createdAt?: string }
  ): Checkpoint {
    const cps = this.checkpoints(id);
    const created: Checkpoint = {
      ...cp,
      schemaVersion: cp.schemaVersion ?? SCHEMA_VERSION,
      createdAt: cp.createdAt ?? new Date().toISOString()
    };
    cps.push(created);
    this.saveCheckpoints(id, cps);
    return created;
  }

  updateCheckpoint(id: string, cpId: string, patch: Partial<Checkpoint>): Checkpoint | null {
    const cps = this.checkpoints(id);
    const idx = cps.findIndex((c) => c.id === cpId);
    if (idx < 0) return null;
    const { id: _id, ...safe } = patch as Checkpoint;
    void _id;
    const updated: Checkpoint = { ...cps[idx], ...safe };
    cps[idx] = updated;
    this.saveCheckpoints(id, cps);
    return updated;
  }

  appendEventGuarded(
    id: string,
    e: MeetingEvent,
    guard?: { branchId?: string; expectedStateVersion?: number; isExecutionValid?: () => boolean }
  ): { accepted: boolean; stateVersion: number } {
    const m = this.ensureMigrated(id);
    if (!m) throw new Error('Reunião não encontrada.');
    const curVer = m.stateVersion ?? 1;
    const active = m.activeBranchId || 'main';
    if (guard?.isExecutionValid && !guard.isExecutionValid()) {
      return { accepted: false, stateVersion: curVer };
    }
    if (guard?.branchId && guard.branchId !== active) {
      return { accepted: false, stateVersion: curVer };
    }
    if (guard?.expectedStateVersion !== undefined && guard.expectedStateVersion !== curVer) {
      return { accepted: false, stateVersion: curVer };
    }
    const stamped: MeetingEvent = e.branchId ? e : { ...e, branchId: active };
    appendJsonl(this.eventsFile(id), stamped);
    m.stateVersion = curVer + 1;
    this.save(m);
    return { accepted: true, stateVersion: m.stateVersion };
  }

  appendEvent(id: string, e: MeetingEvent) {
    const m = this.ensureMigrated(id);
    const active = m?.activeBranchId || 'main';
    const stamped: MeetingEvent = e.branchId ? e : { ...e, branchId: active };
    appendJsonl(this.eventsFile(id), stamped);
    if (m) {
      m.stateVersion = (m.stateVersion ?? 1) + 1;
      this.save(m);
    }
  }

  events(id: string): MeetingEvent[] {
    this.ensureMigrated(id);
    return readJsonl<MeetingEvent>(this.eventsFile(id));
  }

  eventsForBranch(id: string, branchId?: string): MeetingEvent[] {
    const m = this.ensureMigrated(id);
    const targetBranch = branchId ?? m?.activeBranchId ?? 'main';
    const all = readJsonl<MeetingEvent>(this.eventsFile(id));
    const meta = this.readBranchMeta(id);

    // Monta cadeia da raiz ate targetBranch com limite de corte por branch
    const chain: Array<{ branchId: string; stopBeforeEventId: string | null }> = [];
    const visited = new Set<string>();
    let cur: string | null = targetBranch;
    let stopBefore: string | null = null;

    while (cur && !visited.has(cur)) {
      visited.add(cur);
      chain.unshift({ branchId: cur, stopBeforeEventId: stopBefore });
      const info: BranchMetaEntry | undefined = meta[cur];
      if (!info || !info.parentBranchId) break;
      stopBefore = info.forkBeforeEventId;
      cur = info.parentBranchId;
    }

    const out: MeetingEvent[] = [];
    for (const seg of chain) {
      const own = all.filter((e) => (e.branchId || 'main') === seg.branchId);
      if (seg.stopBeforeEventId) {
        const idx = own.findIndex((e) => e.id === seg.stopBeforeEventId);
        if (idx >= 0) {
          out.push(...own.slice(0, idx));
          continue;
        }
      }
      out.push(...own);
    }
    return out;
  }

  forkBranch(
    id: string,
    fromEventId: string,
    newUserMsg?: string
  ): { branchId: string; forkCheckpointId: string | null; prevBranchId: string; stateVersion: number } {
    const m = this.ensureMigrated(id);
    if (!m) throw new Error('Reunião não encontrada.');
    const prevBranchId = m.activeBranchId || 'main';
    const activeEvents = this.eventsForBranch(id, prevBranchId);
    const targetEvent = activeEvents.find((e) => e.id === fromEventId);
    if (!targetEvent) throw new Error('Mensagem não encontrada no histórico.');

    const ownerBranchId = targetEvent.branchId || 'main';
    const cps = this.checkpoints(id);
    const prevCp =
      cps.find((c) => c.eventId === fromEventId && c.branchId === ownerBranchId) ??
      cps.find((c) => c.eventId === fromEventId) ??
      null;

    const now = new Date().toISOString();
    const branches = (m.branches?.length
      ? m.branches
      : [{ id: 'main', name: 'Principal', parentBranchId: null, forkCheckpointId: null, createdAt: m.createdAt }]
    ).map((b) => (b.id === prevBranchId ? { ...b, archived: true } : { ...b }));

    const newBranchId = `b-${randomUUID().slice(0, 8)}`;
    const newBranch: BranchInfo = {
      id: newBranchId,
      name: `Ramo ${branches.length}`,
      parentBranchId: ownerBranchId,
      forkCheckpointId: prevCp?.id ?? null,
      createdAt: now
    };
    branches.push(newBranch);

    const meta = this.readBranchMeta(id);
    meta[newBranchId] = {
      parentBranchId: ownerBranchId,
      forkBeforeEventId: fromEventId
    };
    this.saveBranchMeta(id, meta);

    // Novo checkpoint sem reutilizar sessoes nativas de ramo abandonado
    const newCp: Checkpoint = {
      id: `cp-${randomUUID().slice(0, 8)}`,
      parentId: prevCp?.parentId ?? null,
      branchId: newBranchId,
      cycle: targetEvent.cycle,
      eventId: '',
      userMsg: newUserMsg ?? prevCp?.userMsg ?? (targetEvent.type === 'chair' ? targetEvent.text : ''),
      contextHash: '',
      providerSessionIds: {},
      actionIds: [],
      status: 'stopped',
      schemaVersion: SCHEMA_VERSION,
      createdAt: now
    };
    cps.push(newCp);
    this.saveCheckpoints(id, cps);

    m.branches = branches;
    m.activeBranchId = newBranchId;
    m.stateVersion = (m.stateVersion ?? 1) + 1;
    m.updatedAt = now;
    writeJsonAtomic(this.file(id), m);

    return {
      branchId: newBranchId,
      forkCheckpointId: newBranch.forkCheckpointId,
      prevBranchId,
      stateVersion: m.stateVersion
    };
  }

  switchBranch(id: string, branchId: string): Meeting {
    const m = this.ensureMigrated(id);
    if (!m) throw new Error('Reunião não encontrada.');
    const branches = m.branches?.length ? m.branches : [];
    const exists = branches.some((b) => b.id === branchId);
    if (!exists) throw new Error('Ramo não encontrado.');
    m.activeBranchId = branchId;
    m.stateVersion = (m.stateVersion ?? 1) + 1;
    m.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.file(id), m);
    return m;
  }

  siblingBranchesForEvent(id: string, eventId: string): BranchInfo[] {
    const m = this.ensureMigrated(id);
    if (!m) return [];
    const branches = m.branches ?? [];
    const meta = this.readBranchMeta(id);
    const all = readJsonl<MeetingEvent>(this.eventsFile(id));
    const ev = all.find((e) => e.id === eventId);

    const siblingIds = new Set<string>();
    if (ev) siblingIds.add(ev.branchId || 'main');
    for (const [bId, entry] of Object.entries(meta)) {
      if (entry.forkBeforeEventId === eventId) {
        siblingIds.add(bId);
        if (entry.parentBranchId) siblingIds.add(entry.parentBranchId);
      }
    }
    return branches.filter((b) => siblingIds.has(b.id));
  }

  /** Descarta o evento `eventId` e tudo que veio depois, voltando o historico para aquele ponto. */
  rewindToEvent(id: string, eventId: string): { prevMode: 'debate' | 'rapido'; removed: number } {
    const all = this.events(id);
    const idx = all.findIndex((e) => e.id === eventId);
    if (idx < 0) throw new Error('Mensagem não encontrada no histórico.');
    const target = all[idx];
    const cycleEvents = all.slice(idx).filter((e) => e.cycle === target.cycle);
    const prevMode: 'debate' | 'rapido' = cycleEvents.some((e) => e.type === 'stage' || e.type === 'report') ? 'debate' : 'rapido';
    const kept = all.slice(0, idx);
    writeJsonlAtomic(this.eventsFile(id), kept);
    const cycleCount = kept.reduce((max, e) => Math.max(max, e.cycle), 0);
    const curVer = this.stateVersion(id);
    this.update(id, {
      cycleCount,
      state: kept.length > 0 ? 'Concluída' : 'Rascunho',
      closeReason: '',
      stateVersion: curVer + 1
    });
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

  /** Reunioes que estavam em execucao quando o app fechou. */
  recoverInterrupted(): string[] {
    const fixed: string[] = [];
    for (const s of this.list()) {
      let changed = false;
      const m = this.ensureMigrated(s.id);
      if (m && (s.state === 'Em andamento' || s.state === 'Pausada')) {
        m.state = 'Encerrada com falha parcial';
        m.closeReason = 'O aplicativo foi fechado durante a execução. Os resultados coletados foram preservados.';
        this.save(m);
        changed = true;
      }

      const cpFile = this.checkpointsFile(s.id);
      if (existsSync(cpFile)) {
        const cps = readJson<Checkpoint[]>(cpFile, []);
        let cpChanged = false;
        for (const cp of cps) {
          if (cp.status === 'running' || cp.status === 'stopping') {
            cp.status = 'interrupted';
            cpChanged = true;
          }
        }
        if (cpChanged) {
          writeJsonAtomic(cpFile, cps);
          changed = true;
        }
      }

      const evFile = this.eventsFile(s.id);
      if (existsSync(evFile)) {
        const evs = readJsonl<MeetingEvent>(evFile);
        let evChanged = false;
        for (const e of evs) {
          if (e.type === 'turn') {
            const st = e.status as string;
            if ((e.partial === true && st !== 'interrompido') || st === 'running' || st === 'stopping') {
              e.status = 'interrompido';
              evChanged = true;
            }
          }
        }
        if (evChanged) {
          writeJsonlAtomic(evFile, evs);
          changed = true;
        }
      }

      if (changed) fixed.push(s.id);
    }
    return fixed;
  }
}
export type { ProviderId };
