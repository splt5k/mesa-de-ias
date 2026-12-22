import { statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PROVIDER_IDS, PROVIDER_LABEL,
  type ActionRecord, type AppSettings, type AppState, type ChangeLogEntry, type ContextItem, type CycleMode, type Meeting, type MeetingDetail, type MeetingEvent,
  type MeetingSummary, type NewMeetingInput, type Playbook, type ProviderId, type ProviderInfo, type ProviderPrefs, type ReportEvent, type RollbackResult,
  type RunSnapshot, type ScanResult, type SshStatus, type TerminalChunk, type Turn, type WorkspaceMemory, type AcaoProposta
} from '../shared/types';
import type { MesaEvents, PastedAttachment, Result, SshCreds } from '../shared/api';
import type { PortablePaths } from '../core/storage/paths';
import { AuthService } from '../core/auth/auth';
import { SettingsStore } from '../core/auth/settings';
import { MeetingRepo } from '../core/meetings/repo';
import { ProviderService } from '../core/providers/service';
import { prepareCli } from '../core/providers/prepare';
import { ADAPTERS } from '../core/providers/adapters';
import { killAllChildren } from '../core/providers/runner';
import { DebateRun, generateNarrative } from '../core/debate/engine';
import { buildContext, contextHash, estimateContext } from '../core/context/store';
import { buildWorkspaceManifest, scanFolder } from '../core/context/scanner';
import { WorkspaceMemoryStore } from '../core/context/workspaceMemory';
import { PlaybookStore } from '../core/debate/playbooks';
import { buildExecutiveState, formatExecutiveState } from '../core/debate/convergence';
import { createGitSnapshot, isGitRepo } from '../core/actions/rollback';
import { listWorkspace } from '../core/resources/workspace';
import { SshSession } from '../core/resources/ssh';
import { reportToMarkdown } from '../core/debate/report';
import { buildConversationPdfHtml } from '../core/meetings/pdfHtml';
import { redact } from '../core/logging/redact';
import type { ActionExecutors } from '../core/actions/manager';
import { triggerWindowsVoiceTyping } from './dictation';

export interface WebBridge {
  extractPage(): Promise<{ title: string; url: string; text: string; selection: string; screenshotBase64: string } | null>;
  runAction(a: AcaoProposta, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<string>;
  hide(): void;
}

export interface CoreHooks {
  send<K extends keyof MesaEvents>(channel: K, payload: MesaEvents[K]): void;
  web: WebBridge;
  saveDialog(defaultName: string, ext: string): Promise<string | null>;
  exportPdfHtml?(file: string, html: string): Promise<void>;
  version: string;
}

const ok = (): Result => ({ ok: true });
const fail = (e: unknown): Result<never> => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

const idle = (meetingId: string): RunSnapshot => ({ meetingId, running: false, paused: false, stage: 0, round: 0, cycle: 0, startedAt: '', participants: [] });

export class MesaCore {
  auth: AuthService;
  settings: SettingsStore;
  repo: MeetingRepo;
  providers: ProviderService;
  playbooks: PlaybookStore;
  workspaceMemory: WorkspaceMemoryStore;
  private runs = new Map<string, DebateRun>();
  private lastRun = new Map<string, RunSnapshot>();
  private ssh = new Map<string, SshSession>();
  private infoCache: { at: number; list: ProviderInfo[] } | null = null;
  private syncFlags = new Map<string, boolean>();
  private syncedItems = new Map<string, string[]>();
  private lastCycleInfo = new Map<string, { text: string; mode: CycleMode; interrupted: ProviderId[]; completed: Turn[]; resumeUntil: number; checkpointId: string; branchId: string }>();
  private dirtySessions = new Map<string, Set<ProviderId>>();
  private sessionIds = new Map<string, Partial<Record<ProviderId, string>>>();
  private activeExec = new Map<string, number>();
  private execCounter = 1;

  constructor(public paths: PortablePaths, private env: { nodeExec: string; nodeIsElectron: boolean }, private hooks: CoreHooks) {
    this.auth = new AuthService(paths.configFile, paths.sessionsDir, paths.sessionRuntimeDir);
    this.settings = new SettingsStore(this.auth, paths.configFile);
    this.playbooks = new PlaybookStore(paths.appStateDir);
    this.workspaceMemory = new WorkspaceMemoryStore(paths.appStateDir);
    this.providers = new ProviderService({
      cliDir: paths.cliDir,
      sessionRuntimeDir: paths.sessionRuntimeDir,
      sandboxRoot: join(tmpdir(), 'mesa-de-ias-sandbox'),
      nodeExec: env.nodeExec,
      nodeIsElectron: env.nodeIsElectron,
      getPrefs: (id) => this.settings.prefs(id)
    });
    const self = this;
    this.repo = new MeetingRepo(paths.meetingsDir, {
      get limits() {
        return self.settings.get().defaultLimits;
      },
      participants: () =>
        PROVIDER_IDS.map((p) => {
          const info = self.infoCache?.list.find((i) => i.id === p);
          const pr = self.settings.prefs(p);
          return { provider: p, enabled: info?.state === 'conectado', model: pr.model, effort: pr.effort };
        })
    });
  }

  /** Inicialização: limpa resíduos e recupera reuniões interrompidas. */
  boot() {
    this.auth.cleanupStaleRuntime();
    this.repo.recoverInterrupted();
  }

  private send = <K extends keyof MesaEvents>(c: K, p: MesaEvents[K]) => this.hooks.send(c, p);

  // ------------------------------------------------------------ app / auth
  appState(): AppState {
    const first = this.auth.isFirstRun();
    return { firstRun: first, locked: !first && !this.auth.isUnlocked(), ownerName: this.auth.ownerName(), root: this.paths.root, fallback: this.paths.fallback, version: this.hooks.version };
  }
  isUnlocked() {
    return this.auth.isUnlocked();
  }
  setup(name: string, password: string): Result {
    try {
      if (!this.auth.isFirstRun()) throw new Error('A configuração inicial já foi feita.');
      this.auth.setup(name, password);
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  unlock(password: string): Result {
    try {
      return this.auth.unlock(password) ? ok() : { ok: false, error: 'Senha incorreta.' };
    } catch (e) {
      return fail(e);
    }
  }
  lock(reason: 'manual' | 'inatividade' = 'manual'): Result {
    try {
      this.stopAll();
      this.hooks.web.hide();
      this.auth.lock();
      this.infoCache = null;
      this.send('app:locked', { reason });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  updateProfile(input: { currentPassword: string; name?: string; newPassword?: string }): Result {
    try {
      this.auth.updateProfile(input.currentPassword, { name: input.name, newPassword: input.newPassword });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  resetLocalAccess(): Result {
    try {
      this.stopAll();
      this.auth.resetLocalAccess();
      this.infoCache = null;
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  /** Antes de fechar o app: mata processos filhos e re-criptografa a sessão. */
  shutdown() {
    this.stopAllNow();
    for (const s of this.ssh.values()) s.disconnect();
    killAllChildren();
    try {
      if (this.auth.isUnlocked()) this.auth.lock();
      else this.auth.wipeRuntime();
    } catch {
      this.auth.wipeRuntime();
    }
  }
  private stopAllNow() {
    for (const r of this.runs.values()) r.stop();
  }
  private stopAll() {
    this.stopAllNow();
    for (const s of this.ssh.values()) s.disconnect();
    killAllChildren();
  }

  getSettings(): AppSettings {
    return this.settings.get();
  }
  saveSettings(patch: Partial<AppSettings>): Result {
    try {
      this.settings.save(patch);
      return ok();
    } catch (e) {
      return fail(e);
    }
  }

  // ------------------------------------------------------------ provedores
  async listProviders(force = false): Promise<ProviderInfo[]> {
    if (!force && this.infoCache && Date.now() - this.infoCache.at < 45_000) return this.infoCache.list;
    const list = await Promise.all(PROVIDER_IDS.map((id) => this.providers.info(id)));
    this.infoCache = { at: Date.now(), list };
    return list;
  }
  async testProvider(id: ProviderId): Promise<Result<{ message: string; ms: number }>> {
    const t0 = Date.now();
    try {
      const info = await this.providers.info(id);
      if (info.state === 'nao_instalada') return { ok: false, error: info.detail };
      if (info.state !== 'conectado') return { ok: false, error: `Estado: ${info.state}. ${info.detail}` };
      const pr = this.settings.prefs(id);
      const r = await this.providers.invoke(id, { prompt: 'Responda apenas com a palavra: ok', model: pr.model, effort: '', images: [], timeoutMs: 90_000 });
      this.infoCache = null;
      if (!r.ok) return { ok: false, error: r.error ?? 'Falha no teste' };
      if (this.auth.isUnlocked()) this.auth.persistVault();
      return { ok: true, data: { message: `Resposta recebida: "${r.text.trim().slice(0, 80)}"`, ms: Date.now() - t0 } };
    } catch (e) {
      return fail(e);
    }
  }
  loginProvider(id: ProviderId): Result {
    this.infoCache = null;
    const r = this.providers.login(id);
    return r.ok ? ok() : { ok: false, error: r.error };
  }
  async logoutProvider(id: ProviderId): Promise<Result> {
    this.infoCache = null;
    const r = await this.providers.logout(id);
    if (r.ok && this.auth.isUnlocked()) this.auth.persistVault();
    return r.ok ? ok() : { ok: false, error: r.error };
  }
  async prepareCli(id: ProviderId): Promise<Result<string>> {
    try {
      const { defaultWhere } = await import('../core/providers/resolve');
      const local = defaultWhere(ADAPTERS[id].exeNames[0]).find((p) => p.toLowerCase().endsWith('.exe'));
      const msg = await prepareCli(id, this.paths.cliDir, { fromPath: local });
      this.infoCache = null;
      return { ok: true, data: msg };
    } catch (e) {
      return fail(e);
    }
  }
  saveProviderPrefs(id: ProviderId, prefs: Partial<ProviderPrefs>): Result {
    try {
      const cur = this.settings.get().providers;
      this.settings.save({ providers: { ...cur, [id]: { ...cur[id], ...prefs } } });
      this.infoCache = null;
      return ok();
    } catch (e) {
      return fail(e);
    }
  }

  // ------------------------------------------------------------ reuniões
  listMeetings(): MeetingSummary[] {
    return this.repo.list();
  }
  async createMeeting(input: NewMeetingInput): Promise<Meeting> {
    await this.listProviders().catch(() => undefined);
    const defaults = this.settings.get().defaultLimits;
    const m = this.repo.create(input);
    if (!input.copyFrom) this.repo.update(m.id, { limits: { ...defaults } });
    return this.repo.get(m.id);
  }
  getMeeting(id: string): MeetingDetail {
    const m = this.repo.get(id);
    const a = this.repo.actions(id);
    const activeBranchId = this.repo.activeBranchId(id);
    const stateVersion = this.repo.stateVersion(id);
    const mem = m.workspaceRoot ? this.workspaceMemory.getOrDetect(m.workspaceRoot) : null;
    const baseRun = this.lastRun.get(id) ?? idle(id);
    const info = this.lastCycleInfo.get(id);
    const canResume = Boolean(info && info.interrupted.length > 0 && Date.now() < info.resumeUntil && !baseRun.running);
    return {
      meeting: m,
      events: this.repo.eventsForBranch(id, activeBranchId),
      context: this.repo.context(id).list(),
      actions: a.list(),
      log: a.log(),
      run: {
        ...baseRun,
        branchId: activeBranchId,
        stateVersion,
        stoppedCanResume: canResume,
        stoppedResumeUntil: canResume ? info?.resumeUntil : undefined,
        interruptedProviders: canResume ? info?.interrupted : undefined
      },
      checkpoints: this.repo.checkpoints(id),
      branches: m.branches ?? [],
      activeBranchId,
      stateVersion,
      workspaceMemory: mem
    };
  }
  updateMeeting(id: string, patch: Partial<Meeting>): Meeting {
    const keys = Object.keys(patch);
    if (keys.length === 1 && keys[0] === 'draft') {
      const m = this.repo.get(id);
      m.draft = patch.draft ?? '';
      this.repo.save(m);
      return m;
    }
    const m = this.repo.update(id, patch);
    this.send('meeting:changed', { meetingId: id, stateVersion: this.repo.stateVersion(id), branchId: this.repo.activeBranchId(id) });
    return m;
  }
  deleteMeeting(id: string): Result {
    try {
      this.runs.get(id)?.stop();
      this.ssh.get(id)?.disconnect();
      this.ssh.delete(id);
      this.runs.delete(id);
      this.repo.delete(id);
      return ok();
    } catch (e) {
      return fail(e);
    }
  }

  // ------------------------------------------------------------ execução
  private emitChanged(id: string) {
    this.send('meeting:changed', {
      meetingId: id,
      stateVersion: this.repo.stateVersion(id),
      branchId: this.repo.activeBranchId(id)
    });
  }

  private getManifest(id: string): string {
    const m = this.repo.get(id);
    if (!m.workspaceRoot) return '';
    try {
      const mem = this.workspaceMemory.getOrDetect(m.workspaceRoot);
      return buildWorkspaceManifest(m.workspaceRoot, { maxLines: 40, memory: mem });
    } catch {
      return '';
    }
  }

  private resourcesDigest(id: string) {
    return async (): Promise<string> => {
      const m = this.repo.get(id);
      const parts: string[] = [];
      if (m.workspaceRoot) {
        const manifest = this.getManifest(id);
        if (manifest) parts.push(manifest);
      }
      const s = this.ssh.get(id);
      if (s?.status().connected) {
        const buf = redact(s.buffer().slice(-8000)).trim();
        const st = s.status();
        const cancelNote = st.cancelable === false ? ' [aviso: shell remoto nao cancelavel]' : '';
        parts.push(`Terminal SSH conectado (${st.username}@${st.host})${cancelNote} - saida recente:\n${buf || '(sem saida ainda)'}`);
      }
      try {
        const page = await this.hooks.web.extractPage();
        if (page && page.url && !/^about:blank$/i.test(page.url) && !/^https?:\/\/(www\.)?duckduckgo\.com\/?$/i.test(page.url)) {
          const text = redact((page.text || '').trim().slice(0, 12000));
          const sel = page.selection ? `\nSelecao atual: ${redact(page.selection.slice(0, 2000))}` : '';
          parts.push(`Navegador Web integrado (pagina aberta agora):\nTitulo: ${page.title}\nURL: ${page.url}${sel}\nConteudo extraido:\n${text || '(pagina sem texto visivel)'}`);
        }
      } catch {
        /* navegador fechado ou pagina sem resposta */
      }
      return parts.join('\n\n');
    };
  }

  private executors(id: string): ActionExecutors {
    const s = this.ssh.get(id);
    return {
      ssh: s?.status().connected ? (cmd) => s.exec(cmd) : undefined,
      sshHost: () => (s?.status().connected ? `${s.status().username}@${s.status().host}` : ''),
      sshCancelable: () => Boolean(s?.status().cancelable),
      web: (a) => this.hooks.web.runAction(a)
    };
  }

  private dirtySet(id: string): Set<ProviderId> {
    let s = this.dirtySessions.get(id);
    if (!s) {
      s = new Set<ProviderId>();
      this.dirtySessions.set(id, s);
    }
    return s;
  }

  private sessionMap(id: string): Partial<Record<ProviderId, string>> {
    let s = this.sessionIds.get(id);
    if (!s) {
      s = {};
      this.sessionIds.set(id, s);
    }
    return s;
  }

  startCycle(id: string, text: string, mode?: CycleMode, opts?: { priorCompletedTurns?: Turn[]; forceFullContext?: boolean }): Result {
    try {
      if (!text.trim()) throw new Error('Escreva uma mensagem antes de enviar.');
      if (this.runs.get(id)?.isRunning()) throw new Error('Ja existe um ciclo em execucao nesta reuniao.');
      const m = this.repo.get(id);
      const branchId = this.repo.activeBranchId(id);
      const executionId = this.execCounter++;
      this.activeExec.set(id, executionId);
      const ctxStore = this.repo.context(id);
      const ctxHash = contextHash(ctxStore);
      const est = estimateContext(ctxStore, m.limits.contextCharBudget);
      const actions = this.repo.actions(id);
      actions.setExecutors(this.executors(id));
      const gitSnap = m.workspaceRoot && isGitRepo(m.workspaceRoot) ? createGitSnapshot(m.workspaceRoot) : undefined;
      const existingCps = this.repo.checkpoints(id).filter((c) => c.branchId === branchId);
      const parentCpId = existingCps.length ? existingCps[existingCps.length - 1].id : null;
      const cp = this.repo.createCheckpoint(id, {
        id: randomUUID(),
        parentId: parentCpId,
        branchId,
        cycle: m.cycleCount + 1,
        eventId: '',
        userMsg: text,
        contextHash: ctxHash,
        providerSessionIds: {},
        actionIds: [],
        status: 'running',
        gitSnapshot: gitSnap
      });
      const dirty = this.dirtySet(id);
      const sess = this.sessionMap(id);
      const runMode: CycleMode = mode ?? 'rapido';
      const run = new DebateRun({
        meeting: () => this.repo.get(id),
        setMeeting: (patch) => {
          this.repo.update(id, patch);
          this.infoCache = null;
          this.emitChanged(id);
        },
        invoke: (p, req) => {
          const pr = this.settings.prefs(p);
          return this.providers.invoke(p, { ...req, model: req.model || pr.model, effort: req.effort || (pr.effort as typeof req.effort) });
        },
        capabilities: (p) => this.providers.adapter(p).capabilities,
        contextFor: (p, o) => buildContext(ctxStore, {
          ...o,
          forceFull: opts?.forceFullContext,
          sessionResumedClean: opts?.forceFullContext ? false : (!dirty.has(p) && Boolean(sess[p]))
        }),
        appendEvent: (e: MeetingEvent) => {
          const stamped: MeetingEvent = { ...e, branchId, checkpointId: cp.id };
          const guardRes = this.repo.appendEventGuarded(id, stamped, {
            branchId,
            isExecutionValid: () => this.activeExec.get(id) === executionId
          });
          if (!guardRes.accepted) return;
          if (stamped.type === 'chair' && stamped.kind === 'pauta' && !cp.eventId) {
            cp.eventId = stamped.id;
            this.repo.updateCheckpoint(id, cp.id, { eventId: stamped.id });
          }
          this.send('meeting:event', {
            meetingId: id,
            event: stamped,
            stateVersion: guardRes.stateVersion,
            branchId,
            executionId
          });
        },
        emitRun: (s) => {
          const enriched: RunSnapshot = { ...s, branchId, stateVersion: this.repo.stateVersion(id), executionId: s.executionId ?? executionId };
          this.lastRun.set(id, enriched);
          this.send('meeting:run', enriched);
        },
        terminal: (c) => {
          const chunk: TerminalChunk = { ...c, meetingId: id, at: Date.now() };
          this.send('terminal:data', chunk);
        },
        proposeActions: (cycle, by, list) => {
          actions.setExecutors(this.executors(id));
          const createdIds: string[] = [];
          for (const a of list) {
            const rec = actions.propose(cycle, by, a);
            rec.checkpointId = cp.id;
            rec.branchId = branchId;
            rec.gitSnapshot = gitSnap;
            createdIds.push(rec.id);
          }
          if (createdIds.length) {
            const curCp = this.repo.checkpoints(id).find((x) => x.id === cp.id);
            this.repo.updateCheckpoint(id, cp.id, { actionIds: [...new Set([...(curCp?.actionIds ?? []), ...createdIds])] });
          }
          this.infoCache = null;
          this.emitChanged(id);
        },
        resourcesDigest: this.resourcesDigest(id),
        actionsDigest: () => actions.digest(),
        historyDigest: () => {
          const evs = this.repo.eventsForBranch(id, branchId);
          const execState = buildExecutiveState({ events: evs, branchId, checkpointId: cp.id, contextHash: ctxHash });
          return formatExecutiveState(execState);
        },
        executiveState: () => {
          const evs = this.repo.eventsForBranch(id, branchId);
          const execState = buildExecutiveState({ events: evs, branchId, checkpointId: cp.id, contextHash: ctxHash });
          return formatExecutiveState(execState);
        },
        workspaceManifest: () => this.getManifest(id),
        branchId,
        checkpointId: cp.id,
        contextHash: ctxHash,
        executionId,
        onStream: (ev) => {
          if (this.activeExec.get(id) !== executionId) return;
          this.send('meeting:stream', { ...ev, meetingId: id, stateVersion: this.repo.stateVersion(id) });
        },
        isSessionClean: (p) => !dirty.has(p) && Boolean(sess[p]),
        markSessionDirty: (p) => {
          dirty.add(p);
          const cur = this.repo.checkpoints(id).find((x) => x.id === cp.id);
          const ps = { ...(cur?.providerSessionIds ?? {}) };
          if (ps[p]) ps[p] = { ...ps[p]!, dirty: true };
          this.repo.updateCheckpoint(id, cp.id, { providerSessionIds: ps });
        },
        recordSessionId: (p, sid) => {
          sess[p] = sid;
          dirty.delete(p);
          const cur = this.repo.checkpoints(id).find((x) => x.id === cp.id);
          const ps = { ...(cur?.providerSessionIds ?? {}) };
          ps[p] = { sessionId: sid, dirty: false };
          this.repo.updateCheckpoint(id, cp.id, { providerSessionIds: ps });
        },
        getSessionId: (p) => sess[p],
        getStateVersion: () => this.repo.stateVersion(id),
        onBudgetPaused: (info) => {
          const cur = this.lastRun.get(id) ?? idle(id);
          this.send('meeting:run', { ...cur, budgetPaused: info, stateVersion: this.repo.stateVersion(id), branchId });
        },
        onResumeOffer: (interrupted) => {
          const resumeUntil = Date.now() + 10_000;
          this.lastCycleInfo.set(id, {
            text,
            mode: runMode,
            interrupted,
            completed: run.getCompletedTurns(),
            resumeUntil,
            checkpointId: cp.id,
            branchId
          });
          const cur = this.lastRun.get(id) ?? idle(id);
          this.send('meeting:run', {
            ...cur,
            stoppedCanResume: interrupted.length > 0,
            stoppedResumeUntil: resumeUntil,
            interruptedProviders: interrupted,
            stateVersion: this.repo.stateVersion(id),
            branchId
          });
        },
        priorCompletedTurns: opts?.priorCompletedTurns,
        autoVerdict: true,
        notify: (title, body) => this.send('notify', { title, body })
      });
      this.runs.set(id, run);
      if (est.overBudget) this.send('notify', { title: 'Contexto acima do orcamento', body: `O contexto incluido (${est.total} caracteres) excede o orcamento (${m.limits.contextCharBudget}); alguns arquivos serao truncados.` });
      const names = ctxStore.list().filter((i) => i.included && i.supported).map((i) => i.name);
      const urlMatch = text.match(/https?:\/\/[^\s<>"')]+/i);
      const autoNav = async () => {
        if (urlMatch) {
          const rawUrl = urlMatch[0].replace(/[.,;:!?]+$/, '');
          try {
            await this.hooks.web.runAction({
              tipo: 'acao_web', caminho: '', destino: '', conteudo: '', comando: '',
              url: rawUrl, acao_web: 'navegar', seletor: '', valor: '', justificativa: 'URL citada na mensagem do usuario'
            });
          } catch {
            /* segue o ciclo mesmo se a URL falhar */
          }
        }
        return run.run(text, { attachmentNames: names, mode: runMode });
      };
      void autoNav()
        .then((rep) => {
          const nextStatus = rep.outcome === 'Encerramento manual' ? 'stopped' : rep.outcome === 'Falha de um ou mais participantes' ? 'error' : 'done';
          this.repo.updateCheckpoint(id, cp.id, { status: nextStatus });
        })
        .catch((e) => {
          this.repo.updateCheckpoint(id, cp.id, { status: 'error' });
          this.send('notify', { title: 'Erro no ciclo', body: (e as Error).message });
        })
        .finally(() => {
          try {
            if (this.auth.isUnlocked()) this.auth.persistVault();
          } catch {
            /* ignora */
          }
          this.infoCache = null;
          this.emitChanged(id);
        });
      this.emitChanged(id);
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  editPrompt(id: string, eventId: string, text: string, mode?: CycleMode): Result {
    try {
      if (!text.trim()) throw new Error('Escreva uma mensagem antes de reenviar.');
      if (this.runs.get(id)?.isRunning()) throw new Error('Pare o ciclo em andamento antes de editar uma mensagem.');
      this.repo.forkBranch(id, eventId, text);
      // Nunca reutiliza sessao nativa de ramo abandonado
      this.sessionIds.delete(id);
      this.dirtySessions.delete(id);
      this.emitChanged(id);
      return this.startCycle(id, text, mode ?? 'rapido');
    } catch (e) {
      return fail(e);
    }
  }
  pause(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Nenhum ciclo em execucao.' };
    r.pause();
    this.repo.update(id, { state: 'Pausada' });
    this.emitChanged(id);
    return ok();
  }
  resume(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isPaused()) return { ok: false, error: 'A reuniao nao esta pausada.' };
    this.repo.update(id, { state: 'Em andamento' });
    r.resume();
    this.emitChanged(id);
    return ok();
  }
  stop(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Nenhum ciclo em execucao.' };
    // Invalida executionId no main ANTES do abort/kill
    this.activeExec.set(id, this.execCounter++);
    r.stop();
    this.emitChanged(id);
    return ok();
  }
  resumeInterrupted(id: string): Result {
    const info = this.lastCycleInfo.get(id);
    if (!info || !info.interrupted.length || Date.now() >= info.resumeUntil) {
      return { ok: false, error: 'Janela de retomada expirada ou nenhum turno interrompido.' };
    }
    this.lastCycleInfo.delete(id);
    return this.startCycle(id, info.text, info.mode, { priorCompletedTurns: info.completed });
  }
  continueOverBudget(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Nenhum ciclo aguardando orcamento.' };
    r.continueOverBudget();
    this.emitChanged(id);
    return ok();
  }
  expandContextTurn(id: string, turnId: string): Result {
    try {
      const evs = this.repo.eventsForBranch(id);
      const t = evs.find((e): e is Turn => e.type === 'turn' && e.id === turnId);
      if (!t) throw new Error('Turno nao encontrado.');
      const chair = [...evs].reverse().find((e) => e.type === 'chair' && e.kind === 'pauta' && e.cycle === t.cycle);
      if (!chair || chair.type !== 'chair') throw new Error('Pergunta original nao encontrada.');
      return this.startCycle(id, chair.text, 'rapido', { forceFullContext: true });
    } catch (e) {
      return fail(e);
    }
  }
  escalateToMesa(id: string, eventId: string): Result {
    try {
      const evs = this.repo.eventsForBranch(id);
      const ev = evs.find((e) => e.id === eventId);
      if (!ev) throw new Error('Evento nao encontrado.');
      let prompt = '';
      if (ev.type === 'chair') prompt = ev.text;
      else if (ev.type === 'turn') {
        const chair = [...evs].reverse().find((e) => e.type === 'chair' && e.kind === 'pauta' && e.cycle === ev.cycle);
        if (chair && chair.type === 'chair') prompt = chair.text;
      }
      if (!prompt) throw new Error('Pergunta original nao encontrada para escalada.');
      return this.startCycle(id, prompt, 'debate');
    } catch (e) {
      return fail(e);
    }
  }
  setTurnContextIncluded(id: string, turnId: string, included: boolean): Result {
    try {
      const all = this.repo.events(id);
      const idx = all.findIndex((e) => e.type === 'turn' && e.id === turnId);
      if (idx < 0) throw new Error('Turno nao encontrado.');
      const cur = all[idx] as Turn;
      cur.excludedFromContext = !included;
      const { writeJsonlAtomic } = require('../core/storage/atomic') as typeof import('../core/storage/atomic');
      writeJsonlAtomic(join(this.repo.meetingDir(id), 'events.jsonl'), all);
      this.emitChanged(id);
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  switchBranch(id: string, branchId: string): Result<MeetingDetail> {
    try {
      if (this.runs.get(id)?.isRunning()) throw new Error('Pare o ciclo antes de trocar de ramo.');
      this.repo.switchBranch(id, branchId);
      this.sessionIds.delete(id);
      this.dirtySessions.delete(id);
      this.emitChanged(id);
      return { ok: true, data: this.getMeeting(id) };
    } catch (e) {
      return fail(e);
    }
  }
  async rewindCheckpoint(id: string, checkpointId: string, opts?: { revertFiles?: boolean; selectedPaths?: string[] }): Promise<Result<{ detail: MeetingDetail; rollback?: RollbackResult }>> {
    try {
      if (this.runs.get(id)?.isRunning()) throw new Error('Pare o ciclo antes de voltar no tempo.');
      const cps = this.repo.checkpoints(id);
      const cp = cps.find((c) => c.id === checkpointId);
      if (!cp) throw new Error('Checkpoint nao encontrado.');
      let rollback: RollbackResult | undefined;
      if (opts?.revertFiles) {
        const actions = this.repo.actions(id);
        const targetIds = cp.actionIds ?? [];
        rollback = await actions.rollbackBatch(targetIds, { selectedPaths: opts.selectedPaths, gitSnapshot: cp.gitSnapshot });
        if (!rollback.ok && rollback.conflicts.length > 0) {
          return { ok: true, data: { detail: this.getMeeting(id), rollback } };
        }
      }
      if (cp.eventId) this.repo.forkBranch(id, cp.eventId);
      this.sessionIds.delete(id);
      this.dirtySessions.delete(id);
      this.emitChanged(id);
      return { ok: true, data: { detail: this.getMeeting(id), rollback } };
    } catch (e) {
      return fail(e);
    }
  }
  listPlaybooks(): Playbook[] {
    return this.playbooks.list();
  }
  savePlaybook(p: Omit<Playbook, 'id'> & { id?: string }): Result<Playbook> {
    try {
      return { ok: true, data: this.playbooks.save(p) };
    } catch (e) {
      return fail(e);
    }
  }
  deletePlaybook(id: string): Result {
    try {
      const removed = this.playbooks.delete(id);
      return removed ? ok() : { ok: false, error: 'Playbook nao encontrado ou embutido.' };
    } catch (e) {
      return fail(e);
    }
  }
  getWorkspaceMemory(meetingId: string): WorkspaceMemory | null {
    const m = this.repo.get(meetingId);
    if (!m.workspaceRoot) return null;
    return this.workspaceMemory.getOrDetect(m.workspaceRoot);
  }
  saveWorkspaceMemory(meetingId: string, mem: Partial<WorkspaceMemory>): Result<WorkspaceMemory> {
    try {
      const m = this.repo.get(meetingId);
      if (!m.workspaceRoot) throw new Error('Nenhum workspace vinculado a esta conversa.');
      const saved = this.workspaceMemory.save(m.workspaceRoot, mem);
      this.emitChanged(meetingId);
      return { ok: true, data: saved };
    } catch (e) {
      return fail(e);
    }
  }
  async triggerDictation(): Promise<Result<{ engine: 'windows-voice-typing' }>> {
    try {
      await triggerWindowsVoiceTyping();
      return { ok: true, data: { engine: 'windows-voice-typing' } };
    } catch (e) {
      return fail(e);
    }
  }
  sendDirective(id: string, text: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Não há ciclo em execução; use "Iniciar debate" para abrir um novo ciclo.' };
    if (!text.trim()) return { ok: false, error: 'Diretriz vazia.' };
    r.addDirective(text);
    this.send('meeting:changed', { meetingId: id });
    return ok();
  }
  async generateNarrative(id: string, cycle: number, reporter: ProviderId): Promise<Result> {
    try {
      const evs = this.repo.events(id);
      const rep = [...evs].reverse().find((e): e is ReportEvent => e.type === 'report' && e.cycle === cycle);
      if (!rep) throw new Error('Relatório do ciclo não encontrado.');
      const pautaEv = evs.find((e) => e.type === 'chair' && e.cycle === cycle && e.kind === 'pauta');
      const pauta = pautaEv && pautaEv.type === 'chair' ? pautaEv.text : '';
      const m = this.repo.get(id);
      const part = m.participants.find((p) => p.provider === reporter);
      const pr = this.settings.prefs(reporter);
      const nar = await generateNarrative((p, req) => this.providers.invoke(p, req), reporter, part?.model || pr.model, rep.report, m.limits.perReplyTimeoutSec * 1000, pauta);
      const ev: ReportEvent = { ...rep, id: randomUUID(), at: new Date().toISOString(), narrative: nar };
      this.repo.appendEvent(id, ev);
      this.send('meeting:event', { meetingId: id, event: ev });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }

  // ------------------------------------------------------------ contexto
  private currentCycle(id: string) {
    const m = this.repo.get(id);
    return this.runs.get(id)?.isRunning() ? m.cycleCount : m.cycleCount + 1;
  }
  addPaths(id: string, paths: string[]): Result<{ added: number; pendingFolders: string[] }> {
    try {
      const store = this.repo.context(id);
      const pending: string[] = [];
      let added = 0;
      const errors: string[] = [];
      for (const p of paths) {
        let st;
        try {
          st = statSync(p);
        } catch {
          errors.push(`Não foi possível acessar: ${p}`);
          continue;
        }
        if (st.isDirectory()) pending.push(p);
        else {
          try {
            store.addFile(p, { cycle: this.currentCycle(id) });
            added++;
          } catch (e) {
            errors.push((e as Error).message);
          }
        }
      }
      this.send('meeting:changed', { meetingId: id });
      return { ok: errors.length === 0 || added > 0 || pending.length > 0, error: errors.join(' | ') || undefined, data: { added, pendingFolders: pending } };
    } catch (e) {
      return fail(e);
    }
  }
  scanFolder(id: string, folder: string): ScanResult {
    return scanFolder(folder, { maxFileKb: this.repo.get(id).limits.maxFileKb });
  }
  addFolderSelection(id: string, folder: string, relPaths: string[]): Result<{ added: number }> {
    try {
      const store = this.repo.context(id);
      const errors: string[] = [];
      let added = 0;
      for (const rel of relPaths) {
        try {
          store.addFile(join(folder, ...rel.split('/')), { cycle: this.currentCycle(id), group: basename(folder), root: folder });
          added++;
        } catch (e) {
          errors.push((e as Error).message);
        }
      }
      this.send('meeting:changed', { meetingId: id });
      return { ok: added > 0 || !errors.length, error: errors.slice(0, 3).join(' | ') || undefined, data: { added } };
    } catch (e) {
      return fail(e);
    }
  }
  addPasted(id: string, att: PastedAttachment): Result<ContextItem> {
    try {
      const it = this.repo.context(id).addPasted(att.kind, att.name, att.data, att.mime, this.currentCycle(id));
      this.send('meeting:changed', { meetingId: id });
      return { ok: true, data: it };
    } catch (e) {
      return fail(e);
    }
  }
  setItemIncluded(id: string, itemId: string, included: boolean): Result {
    try {
      this.repo.context(id).setIncluded(itemId, included);
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  removeItem(id: string, itemId: string): Result {
    this.repo.context(id).remove(itemId);
    this.send('meeting:changed', { meetingId: id });
    return ok();
  }
  readItemText(id: string, itemId: string) {
    return this.repo.context(id).readText(itemId);
  }
  updateItemText(id: string, itemId: string, text: string): Result {
    try {
      this.repo.context(id).updateText(itemId, text);
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  getImageDataUrl(id: string, itemId: string) {
    return this.repo.context(id).imageDataUrl(itemId);
  }
  setWorkspace(id: string, folder: string): Result {
    try {
      if (folder && !statSync(folder).isDirectory()) throw new Error('O caminho não é uma pasta.');
      this.repo.update(id, { workspaceRoot: folder });
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  listWorkspace(id: string) {
    return listWorkspace(this.repo.get(id).workspaceRoot);
  }

  // ------------------------------------------------------------ ações
  async approveAction(id: string, actionId: string, edited?: Partial<AcaoProposta>): Promise<Result> {
    try {
      const a = this.repo.actions(id);
      a.setExecutors(this.executors(id));
      const rec = await a.approve(actionId, edited);
      this.send('meeting:changed', { meetingId: id });
      return rec.status === 'executada' ? ok() : { ok: false, error: rec.output };
    } catch (e) {
      return fail(e);
    }
  }
  rejectAction(id: string, actionId: string): Result {
    try {
      this.repo.actions(id).reject(actionId);
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  async rollbackAction(id: string, actionId: string): Promise<Result> {
    try {
      await this.repo.actions(id).rollback(actionId);
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  listActions(id: string): { actions: ActionRecord[]; log: ChangeLogEntry[] } {
    const a = this.repo.actions(id);
    return { actions: a.list(), log: a.log() };
  }

  // ------------------------------------------------------------ SSH
  async sshConnect(id: string, c: SshCreds): Promise<Result> {
    try {
      this.ssh.get(id)?.disconnect();
      const s = new SshSession(
        (text) => this.send('terminal:data', { meetingId: id, source: 'ssh', provider: 'ssh', stream: 'stdout', text, at: Date.now() }),
        (status) => this.send('ssh:status', { meetingId: id, status })
      );
      this.ssh.set(id, s);
      await s.connect(c); // credenciais não são retidas após conectar
      this.repo.actions(id).setExecutors(this.executors(id));
      return ok();
    } catch (e) {
      this.ssh.delete(id);
      return fail(e);
    }
  }
  sshDisconnect(id: string): Result {
    this.ssh.get(id)?.disconnect();
    return ok();
  }
  sshInput(id: string, data: string) {
    this.ssh.get(id)?.input(data);
  }
  sshStatus(id: string): SshStatus {
    return this.ssh.get(id)?.status() ?? { connected: false, host: '', username: '' };
  }
  sshBuffer(id: string) {
    return this.ssh.get(id)?.buffer() ?? '';
  }

  // ------------------------------------------------------------ web → mesa
  async sendPage(id: string, selectionOnly: boolean): Promise<Result> {
    try {
      const page = await this.hooks.web.extractPage();
      if (!page) throw new Error('Nenhuma página aberta no navegador interno.');
      const store = this.repo.context(id);
      const cycle = this.currentCycle(id);
      const host = (() => { try { return new URL(page.url).host; } catch { return page.url; } })();
      if (selectionOnly) {
        if (!page.selection.trim()) throw new Error('Selecione um trecho na página primeiro.');
        store.addPasted('texto', `Seleção de ${host}`, `Fonte: ${page.url}\n\n${page.selection}`, undefined, cycle);
      } else {
        const ids: string[] = [];
        ids.push(store.addPasted('texto', `Página: ${page.title || host}`, `URL: ${page.url}\nTítulo: ${page.title}\n\n${page.text}`, undefined, cycle).id);
        if (page.screenshotBase64) ids.push(store.addPasted('imagem', `Screenshot: ${page.title || host}`, page.screenshotBase64, 'image/png', cycle).id);
        this.syncedItems.set(id, ids);
      }
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  /** Sincronização da aba ativa: substitui os itens da última sincronização. */
  async syncActive(id: string, enabled: boolean) {
    this.syncFlags.set(id, enabled);
    if (enabled) await this.resync(id);
  }
  async onWebPageChanged() {
    for (const [id, on] of this.syncFlags) if (on) await this.resync(id);
  }
  private async resync(id: string) {
    const store = this.repo.context(id);
    for (const old of this.syncedItems.get(id) ?? []) store.remove(old);
    this.syncedItems.delete(id);
    await this.sendPage(id, false);
  }

  // ------------------------------------------------------------ exportação
  private latestReport(id: string, cycle: number): ReportEvent | undefined {
    return [...this.repo.events(id)].reverse().find((e): e is ReportEvent => e.type === 'report' && e.cycle === cycle);
  }
  reportMarkdown(id: string, cycle: number): string {
    const rep = this.latestReport(id, cycle);
    if (!rep) return '';
    return reportToMarkdown(this.repo.get(id), rep.report, rep.narrative, this.repo.actions(id).log().map((l) => ({ at: l.at, event: l.event, proposedBy: l.proposedBy, resource: l.resource, detail: l.detail, status: l.status })));
  }
  async exportReport(id: string, cycle: number, format: 'md' | 'json'): Promise<Result<string>> {
    try {
      const rep = this.latestReport(id, cycle);
      if (!rep) throw new Error('Este ciclo ainda não tem relatório.');
      const m = this.repo.get(id);
      const file = await this.hooks.saveDialog(`${m.name.replace(/[^\w\- ]+/g, '_')}-ciclo-${cycle}.${format}`, format);
      if (!file) return { ok: false, error: 'Exportação cancelada.' };
      if (format === 'md') writeFileSync(file, this.reportMarkdown(id, cycle), 'utf8');
      else {
        const turns = this.repo.events(id).filter((e) => e.type === 'turn' && e.cycle === cycle);
        writeFileSync(file, JSON.stringify({ reuniao: { id: m.id, nome: m.name, assunto: m.subject }, ciclo: cycle, relatorio: rep.report, sintese_narrativa: rep.narrative, turnos: turns, log_de_mudancas: this.repo.actions(id).log() }, null, 2), 'utf8');
      }
      return { ok: true, data: file };
    } catch (e) {
      return fail(e);
    }
  }

  async exportPdf(id: string): Promise<Result<string>> {
    try {
      if (!this.hooks.exportPdfHtml) throw new Error('Exportação de PDF indisponível neste ambiente.');
      const m = this.repo.get(id);
      const evs = this.repo.events(id);
      if (!evs.length) throw new Error('A conversa está vazia.');
      const safeName = (m.name || 'conversa').replace(/[^\w\- ]+/g, '_').trim() || 'conversa';
      const file = await this.hooks.saveDialog(`${safeName}.pdf`, 'pdf');
      if (!file) return { ok: false, error: 'Exportação cancelada.' };
      const html = buildConversationPdfHtml(m, evs);
      await this.hooks.exportPdfHtml(file, html);
      return { ok: true, data: file };
    } catch (e) {
      return fail(e);
    }
  }
}
