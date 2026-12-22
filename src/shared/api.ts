import type {
  ActionRecord, AppSettings, AppState, ContextItem, CycleMode, Meeting, MeetingDetail, MeetingEvent, MeetingSummary,
  NewMeetingInput, Playbook, ProviderId, ProviderInfo, ProviderPrefs, RollbackResult, RunSnapshot, ScanResult,
  SshStatus, StreamChunkEvent, TerminalChunk, WebState, WorkspaceMemory, AcaoProposta, ChangeLogEntry
} from './types';

export interface Result<T = void> { ok: boolean; error?: string; data?: T }

export interface PastedAttachment { kind: 'imagem' | 'texto'; name: string; /** base64 (imagem) ou texto puro */ data: string; mime?: string }

export interface SshCreds { host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string }

export interface WebBounds { x: number; y: number; width: number; height: number }

export type MesaEvents = {
  /** novo evento persistido da reunião (turn, stage, chair, report) */
  'meeting:event': { meetingId: string; event: MeetingEvent; stateVersion?: number; branchId?: string; executionId?: number };
  /** chunk progressivo de streaming (Modo Rápido/Duplo) */
  'meeting:stream': StreamChunkEvent;
  /** estado de execução (participantes, etapa, pausa) */
  'meeting:run': RunSnapshot;
  /** meeting mudou (estado, nome, contexto, ações) - recarregar detalhes */
  'meeting:changed': { meetingId: string; stateVersion?: number; branchId?: string };
  'terminal:data': TerminalChunk;
  'ssh:status': { meetingId: string; status: SshStatus };
  'web:state': WebState;
  'web:selection': { text: string };
  'app:locked': { reason: 'manual' | 'inatividade' };
  'net:status': { online: boolean };
  'notify': { title: string; body: string };
};

/** Contrato IPC tipado exposto como window.mesa pelo preload. */
export interface MesaApi {
  // ---- app / auth ----
  appState(): Promise<AppState>;
  setup(name: string, password: string): Promise<Result>;
  unlock(password: string): Promise<Result>;
  lock(): Promise<Result>;
  updateProfile(input: { currentPassword: string; name?: string; newPassword?: string }): Promise<Result>;
  /** redefinição local: apaga config.json (hash) e cofre de sessões; mantém reuniões */
  resetLocalAccess(): Promise<Result>;
  getSettings(): Promise<AppSettings>;
  saveSettings(patch: Partial<AppSettings>): Promise<Result>;
  openExternal(url: string): Promise<void>;
  pathForFile(file: File): string;
  pickFiles(kind: 'arquivos' | 'pasta' | 'imagens'): Promise<string[]>;

  // ---- provedores ----
  listProviders(): Promise<ProviderInfo[]>;
  testProvider(id: ProviderId): Promise<Result<{ message: string; ms: number }>>;
  loginProvider(id: ProviderId): Promise<Result>;
  logoutProvider(id: ProviderId): Promise<Result>;
  prepareCli(id: ProviderId): Promise<Result<string>>;
  saveProviderPrefs(id: ProviderId, prefs: Partial<ProviderPrefs>): Promise<Result>;

  // ---- reuniões ----
  listMeetings(): Promise<MeetingSummary[]>;
  createMeeting(input: NewMeetingInput): Promise<Meeting>;
  getMeeting(id: string): Promise<MeetingDetail>;
  updateMeeting(id: string, patch: Partial<Meeting>): Promise<Meeting>;
  deleteMeeting(id: string): Promise<Result>;

  // ---- execução do debate ----
  /** Inicia um novo ciclo (ou envia mensagem no modo rápido/debate). */
  startCycle(id: string, text: string, mode?: CycleMode): Promise<Result>;
  /** Edita uma mensagem enviada, volta o histórico até ela e reenvia para as IAs. */
  editPrompt(id: string, eventId: string, text: string, mode?: CycleMode): Promise<Result>;
  pause(id: string): Promise<Result>;
  resume(id: string): Promise<Result>;
  stop(id: string): Promise<Result>;
  resumeInterrupted(id: string): Promise<Result>;
  continueOverBudget(id: string): Promise<Result>;
  expandContextTurn(id: string, turnId: string): Promise<Result>;
  escalateToMesa(id: string, eventId: string): Promise<Result>;
  setTurnContextIncluded(id: string, turnId: string, included: boolean): Promise<Result>;
  switchBranch(id: string, branchId: string): Promise<Result<MeetingDetail>>;
  rewindCheckpoint(id: string, checkpointId: string, opts?: { revertFiles?: boolean; selectedPaths?: string[] }): Promise<Result<{ detail: MeetingDetail; rollback?: RollbackResult }>>;
  listPlaybooks(): Promise<Playbook[]>;
  savePlaybook(p: Omit<Playbook, 'id'> & { id?: string }): Promise<Result<Playbook>>;
  deletePlaybook(id: string): Promise<Result>;
  getWorkspaceMemory(meetingId: string): Promise<WorkspaceMemory | null>;
  saveWorkspaceMemory(meetingId: string, mem: Partial<WorkspaceMemory>): Promise<Result<WorkspaceMemory>>;
  triggerDictation(): Promise<Result<{ engine: 'windows-voice-typing' }>>;
  sendDirective(id: string, text: string): Promise<Result>;
  generateNarrative(id: string, cycle: number, reporter: ProviderId): Promise<Result>;

  // ---- contexto ----
  addPaths(id: string, paths: string[]): Promise<Result<{ added: number; pendingFolders: string[] }>>;
  scanFolder(id: string, folder: string): Promise<ScanResult>;
  addFolderSelection(id: string, folder: string, relPaths: string[]): Promise<Result<{ added: number }>>;
  addPasted(id: string, att: PastedAttachment): Promise<Result<ContextItem>>;
  setItemIncluded(id: string, itemId: string, included: boolean): Promise<Result>;
  removeItem(id: string, itemId: string): Promise<Result>;
  readItemText(id: string, itemId: string): Promise<string>;
  updateItemText(id: string, itemId: string, text: string): Promise<Result>;
  getImageDataUrl(id: string, itemId: string): Promise<string>;
  setWorkspace(id: string, folder: string): Promise<Result>;
  listWorkspace(id: string): Promise<string[]>;

  // ---- ações / log ----
  approveAction(id: string, actionId: string, edited?: Partial<AcaoProposta>): Promise<Result>;
  rejectAction(id: string, actionId: string): Promise<Result>;
  rollbackAction(id: string, actionId: string): Promise<Result>;
  listActions(id: string): Promise<{ actions: ActionRecord[]; log: ChangeLogEntry[] }>;

  // ---- SSH ----
  sshConnect(id: string, creds: SshCreds): Promise<Result>;
  sshDisconnect(id: string): Promise<Result>;
  sshInput(id: string, data: string): Promise<void>;
  sshStatus(id: string): Promise<SshStatus>;
  sshBuffer(id: string): Promise<string>;

  // ---- navegador web ----
  web: {
    open(): Promise<WebState>;
    newTab(url?: string): Promise<WebState>;
    closeTab(tabId: number): Promise<WebState>;
    activate(tabId: number): Promise<WebState>;
    navigate(input: string): Promise<void>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    /** posiciona/mostra a view nativa sobre o retângulo (px CSS da janela) */
    setBounds(bounds: WebBounds | null): Promise<void>;
    sendPage(id: string): Promise<Result>;
    sendSelection(id: string): Promise<Result>;
    syncActive(id: string, enabled: boolean): Promise<void>;
  };

  // ---- exportação ----
  exportReport(id: string, cycle: number, format: 'md' | 'json'): Promise<Result<string>>;
  exportPdf(id: string): Promise<Result<string>>;
  reportMarkdown(id: string, cycle: number): Promise<string>;

  // ---- eventos ----
  on<K extends keyof MesaEvents>(channel: K, cb: (payload: MesaEvents[K]) => void): () => void;
}

declare global {
  interface Window { mesa: MesaApi }
}
