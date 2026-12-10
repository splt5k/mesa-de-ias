import { statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PROVIDER_IDS, PROVIDER_LABEL,
  type ActionRecord, type AppSettings, type AppState, type ChangeLogEntry, type ContextItem, type CycleMode, type Meeting, type MeetingDetail, type MeetingEvent,
  type MeetingSummary, type NewMeetingInput, type ProviderId, type ProviderInfo, type ProviderPrefs, type ReportEvent, type RunSnapshot, type ScanResult,
  type SshStatus, type TerminalChunk, type AcaoProposta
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
import { buildContext, estimateContext } from '../core/context/store';
import { scanFolder } from '../core/context/scanner';
import { listWorkspace } from '../core/resources/workspace';
import { SshSession } from '../core/resources/ssh';
import { reportToMarkdown } from '../core/debate/report';
import { buildConversationPdfHtml } from '../core/meetings/pdfHtml';
import { redact } from '../core/logging/redact';
import type { ActionExecutors } from '../core/actions/manager';

export interface WebBridge {
  extractPage(): Promise<{ title: string; url: string; text: string; selection: string; screenshotBase64: string } | null>;
  runAction(a: AcaoProposta): Promise<string>;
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
  private runs = new Map<string, DebateRun>();
  private lastRun = new Map<string, RunSnapshot>();
  private ssh = new Map<string, SshSession>();
  private infoCache: { at: number; list: ProviderInfo[] } | null = null;
  private syncFlags = new Map<string, boolean>();
  private syncedItems = new Map<string, string[]>();

  constructor(public paths: PortablePaths, private env: { nodeExec: string; nodeIsElectron: boolean }, private hooks: CoreHooks) {
    this.auth = new AuthService(paths.configFile, paths.sessionsDir, paths.sessionRuntimeDir);
    this.settings = new SettingsStore(this.auth, paths.configFile);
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
    const a = this.repo.actions(id);
    return {
      meeting: this.repo.get(id), events: this.repo.events(id), context: this.repo.context(id).list(),
      actions: a.list(), log: a.log(), run: this.lastRun.get(id) ?? idle(id)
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
    this.send('meeting:changed', { meetingId: id });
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
  private resourcesDigest(id: string) {
    return async (): Promise<string> => {
      const m = this.repo.get(id);
      const parts: string[] = [];
      if (m.workspaceRoot) {
        const files = listWorkspace(m.workspaceRoot, 120);
        parts.push(`Workspace compartilhado (${basename(m.workspaceRoot)}), ${files.length} arquivo(s) listado(s):\n${files.join('\n')}`);
      }
      const s = this.ssh.get(id);
      if (s?.status().connected) {
        const buf = redact(s.buffer().slice(-8000)).trim();
        parts.push(`Terminal SSH conectado (${s.status().username}@${s.status().host}) — saída recente:\n${buf || '(sem saída ainda)'}`);
      }
      try {
        const page = await this.hooks.web.extractPage();
        if (page && page.url && !/^about:blank$/i.test(page.url) && !/^https?:\/\/(www\.)?duckduckgo\.com\/?$/i.test(page.url)) {
          const text = redact((page.text || '').trim().slice(0, 12000));
          const sel = page.selection ? `\nSeleção atual: ${redact(page.selection.slice(0, 2000))}` : '';
          parts.push(`Navegador Web integrado (página aberta agora):\nTítulo: ${page.title}\nURL: ${page.url}${sel}\nConteúdo extraído:\n${text || '(página sem texto visível)'}`);
        }
      } catch {
        /* navegador fechado ou página sem resposta */
      }
      return parts.join('\n\n');
    };
  }

  private executors(id: string): ActionExecutors {
    const s = this.ssh.get(id);
    return {
      ssh: s?.status().connected ? (cmd) => s.exec(cmd) : undefined,
      sshHost: () => (s?.status().connected ? `${s.status().username}@${s.status().host}` : ''),
      web: (a) => this.hooks.web.runAction(a)
    };
  }

  startCycle(id: string, text: string, mode?: CycleMode): Result {
    try {
      if (!text.trim()) throw new Error('Escreva uma mensagem antes de enviar.');
      if (this.runs.get(id)?.isRunning()) throw new Error('Já existe um ciclo em execução nesta reunião.');
      const m = this.repo.get(id);
      const ctxStore = this.repo.context(id);
      const est = estimateContext(ctxStore, m.limits.contextCharBudget);
      const actions = this.repo.actions(id);
      actions.setExecutors(this.executors(id));
      const run = new DebateRun({
        meeting: () => this.repo.get(id),
        setMeeting: (patch) => {
          this.repo.update(id, patch);
          this.infoCache = null;
          this.send('meeting:changed', { meetingId: id });
        },
        invoke: (p, req) => {
          const pr = this.settings.prefs(p);
          return this.providers.invoke(p, { ...req, model: req.model || pr.model, effort: req.effort || (pr.effort as typeof req.effort) });
        },
        capabilities: (p) => this.providers.adapter(p).capabilities,
        contextFor: (_p, o) => buildContext(ctxStore, o),
        appendEvent: (e: MeetingEvent) => {
          this.repo.appendEvent(id, e);
          this.send('meeting:event', { meetingId: id, event: e });
        },
        emitRun: (s) => {
          this.lastRun.set(id, s);
          this.send('meeting:run', s);
        },
        terminal: (c) => {
          const chunk: TerminalChunk = { ...c, meetingId: id, at: Date.now() };
          this.send('terminal:data', chunk);
        },
        proposeActions: (cycle, by, list) => {
          actions.setExecutors(this.executors(id));
          for (const a of list) actions.propose(cycle, by, a);
          this.infoCache = null;
          this.send('meeting:changed', { meetingId: id });
        },
        resourcesDigest: this.resourcesDigest(id),
        actionsDigest: () => actions.digest(),
        historyDigest: () => {
          const evs = this.repo.events(id).slice(-20);
          return evs
            .flatMap((e) => {
              if (e.type === 'chair') return [`Usuário (ciclo ${e.cycle}): ${e.text.slice(0, 600)}`];
              if (e.type === 'report') {
                const v = e.narrative?.text || e.report.consensos[0]?.texto || e.report.consensosParciais[0]?.texto || '';
                return v ? [`Veredito do ciclo ${e.cycle}: ${v.slice(0, 700)}`] : [];
              }
              if (e.type === 'turn' && e.status === 'ok') {
                const body = e.kind === 'chat' ? e.raw : e.structured && 'posicao_final' in e.structured ? e.structured.posicao_final : e.structured && 'proposta' in e.structured ? e.structured.proposta : '';
                return body ? [`${PROVIDER_LABEL[e.provider]} (ciclo ${e.cycle}): ${body.slice(0, 450)}`] : [];
              }
              return [];
            })
            .join('\n');
        },
        autoVerdict: true,
        notify: (title, body) => this.send('notify', { title, body })
      });
      this.runs.set(id, run);
      if (est.overBudget) this.send('notify', { title: 'Contexto acima do orçamento', body: `O contexto incluído (${est.total} caracteres) excede o orçamento (${m.limits.contextCharBudget}); alguns arquivos serão truncados — veja o manifesto de envio.` });
      const names = ctxStore.list().filter((i) => i.included && i.supported).map((i) => i.name);
      const urlMatch = text.match(/https?:\/\/[^\s<>"')]+/i);
      const autoNav = async () => {
        if (urlMatch) {
          const rawUrl = urlMatch[0].replace(/[.,;:!?]+$/, '');
          try {
            await this.hooks.web.runAction({
              tipo: 'acao_web', caminho: '', destino: '', conteudo: '', comando: '',
              url: rawUrl, acao_web: 'navegar', seletor: '', valor: '', justificativa: 'URL citada na mensagem do usuário'
            });
          } catch {
            /* segue o ciclo mesmo se a URL falhar */
          }
        }
        return run.run(text, { attachmentNames: names, mode });
      };
      void autoNav()
        .catch((e) => this.send('notify', { title: 'Erro no ciclo', body: (e as Error).message }))
        .finally(() => {
          try {
            if (this.auth.isUnlocked()) this.auth.persistVault(); // sessões podem ter sido renovadas pelas CLIs
          } catch {
            /* ignora */
          }
          this.infoCache = null;
          this.send('meeting:changed', { meetingId: id });
        });
      this.send('meeting:changed', { meetingId: id });
      return ok();
    } catch (e) {
      return fail(e);
    }
  }
  editPrompt(id: string, eventId: string, text: string, mode?: CycleMode): Result {
    try {
      if (!text.trim()) throw new Error('Escreva uma mensagem antes de reenviar.');
      if (this.runs.get(id)?.isRunning()) throw new Error('Pare o ciclo em andamento antes de editar uma mensagem.');
      const { prevMode } = this.repo.rewindToEvent(id, eventId);
      this.send('meeting:changed', { meetingId: id });
      return this.startCycle(id, text, mode ?? prevMode);
    } catch (e) {
      return fail(e);
    }
  }
  pause(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Nenhum ciclo em execução.' };
    r.pause();
    this.repo.update(id, { state: 'Pausada' });
    this.send('meeting:changed', { meetingId: id });
    return ok();
  }
  resume(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isPaused()) return { ok: false, error: 'A reunião não está pausada.' };
    this.repo.update(id, { state: 'Em andamento' });
    r.resume();
    this.send('meeting:changed', { meetingId: id });
    return ok();
  }
  stop(id: string): Result {
    const r = this.runs.get(id);
    if (!r?.isRunning()) return { ok: false, error: 'Nenhum ciclo em execução.' };
    r.stop();
    return ok();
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
