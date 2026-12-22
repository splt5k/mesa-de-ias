// Tipos de domínio compartilhados entre main, core e renderer. Sem imports de electron/node.

export type ProviderId = 'claude' | 'codex' | 'gemini';
export const PROVIDER_IDS: ProviderId[] = ['claude', 'codex', 'gemini'];
export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: 'Claude', codex: 'OpenAI / Codex', gemini: 'Gemini' };

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ConnectionState = 'conectado' | 'desconectado' | 'expirado' | 'nao_instalada' | 'erro';

export interface ProviderCapabilities {
  images: boolean;
  effort: boolean;
  structuredOutput: boolean;
  efforts: Effort[];
  /** texto livre explicando o que é/ não é suportado e se foi validado */
  notes: string[];
  validated: boolean;
}

export interface ProviderPrefs {
  model: string; // '' = padrão da CLI
  effort: Effort | '';
  /** 'isolada' = sessão em data/ (portátil); 'sistema' = reutiliza o login do PC */
  sessionMode: 'isolada' | 'sistema';
  /** usar CLI do PATH quando não houver em runtime/clis */
  allowPathFallback: boolean;
  models: string[]; // catálogo configurável
}

export interface ProviderQuota {
  fiveHourPct?: number;
  weeklyPct?: number;
  label?: string;
  updatedAt?: string;
}

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  estimated?: boolean;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface PromptBlockMetric {
  bytes: number;
  estimatedTokens: number;
}

export interface PromptBreakdown {
  rules: PromptBlockMetric;
  manifest: PromptBlockMetric;
  executiveState: PromptBlockMetric;
  history: PromptBlockMetric;
  deltaDigest: PromptBlockMetric;
  question: PromptBlockMetric;
  totalBytes: number;
  totalEstimatedTokens: number;
  prefixHash: string;
}

export type ExecutionState =
  | 'idle'
  | 'running'
  | 'stopping'
  | 'cancelRequested'
  | 'stopped'
  | 'unknownRemote'
  | 'interrupted'
  | 'done'
  | 'error';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  state: ConnectionState;
  cliPath: string;
  cliSource: 'runtime' | 'path' | 'nenhuma';
  version: string;
  account: string;
  detail: string;
  capabilities: ProviderCapabilities;
  prefs: ProviderPrefs;
  sessionPortability: string;
  quota?: ProviderQuota;
}

export type MeetingState =
  | 'Rascunho'
  | 'Em andamento'
  | 'Pausada'
  | 'Concluída'
  | 'Encerrada manualmente'
  | 'Encerrada por limite'
  | 'Encerrada com falha parcial';

export type Stage = 1 | 2 | 3 | 4 | 5 | 6;
export type Role = 'Analista' | 'Debatedor' | 'Advogado do Diabo' | 'Revisor' | 'Resposta' | 'Revisor de Risco';
export type CycleMode = 'rapido' | 'duplo' | 'debate';
export type ParticipantRuntimeState = 'Aguardando' | 'Analisando' | 'Respondido' | 'Erro/Timeout';

export interface ParticipantConfig {
  provider: ProviderId;
  enabled: boolean;
  model: string;
  effort: Effort | '';
  /** rótulo anônimo usado nos prompts (Participante A/B/C) */
  label: string;
}

export interface MeetingLimits {
  maxReplyRounds: number; // 1..10
  perReplyTimeoutSec: number;
  cycleTimeoutSec: number;
  contextCharBudget: number; // por participante, na rodada 1
  attachmentsMaxMb: number;
  maxFileKb: number;
  tokenBudgetPerCycle?: number; // 0 ou undefined = sem limite
  riskPatchMaxLines?: number; // padrao 40
}

export type PermissionMode = 'somente_leitura' | 'acao_autorizada';

export interface BranchInfo {
  id: string;
  name: string;
  parentBranchId: string | null;
  forkCheckpointId: string | null;
  createdAt: string;
  archived?: boolean;
}

export interface Checkpoint {
  id: string;
  parentId: string | null;
  branchId: string;
  cycle: number;
  eventId: string;
  userMsg: string;
  contextHash: string;
  providerSessionIds: Partial<Record<ProviderId, { sessionId: string; dirty?: boolean }>>;
  actionIds: string[];
  status: 'running' | 'stopping' | 'stopped' | 'interrupted' | 'done' | 'error';
  gitSnapshot?: string;
  schemaVersion: number;
  createdAt: string;
}

export interface Meeting {
  id: string;
  name: string;
  subject: string;
  createdAt: string;
  updatedAt: string;
  state: MeetingState;
  pinned: boolean;
  archived: boolean;
  participants: ParticipantConfig[];
  limits: MeetingLimits;
  permission: PermissionMode;
  /** relator opcional da síntese narrativa */
  reporter: ProviderId | '';
  workspaceRoot: string;
  cycleCount: number;
  draft: string;
  closeReason: string;
  schemaVersion?: number;
  activeBranchId?: string;
  stateVersion?: number;
  branches?: BranchInfo[];
}

export interface MeetingSummary {
  id: string;
  name: string;
  state: MeetingState;
  pinned: boolean;
  archived: boolean;
  updatedAt: string;
  workspaceRoot: string;
}

// ---------- Contexto ----------
export type ContextKind = 'arquivo' | 'imagem' | 'texto';
export interface ContextItem {
  id: string;
  kind: ContextKind;
  name: string;
  /** caminho original (pode não existir em outro PC) */
  origPath: string;
  /** relativo a data/meetings/<id>/attachments/ */
  snapshot: string;
  chars: number;
  bytes: number;
  included: boolean;
  supported: boolean;
  note: string;
  addedAt: string;
  /** ciclo em que foi adicionado (para deltas) */
  addedInCycle: number;
  group: string; // pasta de origem (agrupa na árvore)
}

export interface ScanEntry {
  relPath: string;
  name: string;
  bytes: number;
  supported: boolean;
  note: string;
  tooLarge: boolean;
}
export interface ScanResult {
  root: string;
  entries: ScanEntry[];
  skippedDirs: string[];
}

export interface SentFile {
  itemId: string;
  name: string;
  status: 'enviado' | 'truncado' | 'nao_enviado';
  note: string;
}

// ---------- Estruturas do debate ----------
export type ArgTipo = 'fato' | 'hipotese' | 'opiniao';
export interface Argumento { id: string; tipo: ArgTipo; texto: string }

export type InteracaoTipo =
  | 'questionamento' | 'contradicao' | 'pedido_evidencia' | 'alternativa' | 'correcao' | 'defesa' | 'critica_advogado_diabo';
export interface Interacao { alvo_argumento_id: string; tipo: InteracaoTipo; texto: string }

export type AcaoTipo = 'criar_arquivo' | 'editar_arquivo' | 'mover_arquivo' | 'remover_arquivo' | 'executar_ssh' | 'acao_web';
export interface AcaoProposta {
  tipo: AcaoTipo;
  caminho: string; // arquivo origem / alvo
  destino: string; // mover
  conteudo: string; // criar/editar: conteúdo completo final
  comando: string; // ssh
  url: string; // web
  acao_web: 'navegar' | 'clicar' | 'preencher' | 'extrair' | '';
  seletor: string;
  valor: string;
  justificativa: string;
}

export interface EstruturaR1 {
  interpretacao: string;
  proposta: string;
  argumentos: Argumento[];
  premissas: string[];
  riscos: string[];
  duvidas: string[];
  acoes_propostas: AcaoProposta[];
}
export interface EstruturaDebate {
  interacoes: Interacao[];
  novos_riscos: string[];
  pontos_sem_dados: string[];
  trouxe_argumento_novo: boolean;
  acoes_propostas: AcaoProposta[];
}
export interface EstruturaRevisao {
  posicao_final: string;
  mudou_de_opiniao: boolean;
  posicao_anterior_revisada: string;
  argumento_motivador_id: string;
  justificativa: string;
  concorda_com_participantes: string[];
  divergencias_remanescentes: string[];
  incertezas: string[];
  acoes_propostas: AcaoProposta[];
}
export type Estrutura = EstruturaR1 | EstruturaDebate | EstruturaRevisao;
export type StageKind = 'analise' | 'debate' | 'advogado' | 'revisao' | 'chat' | 'duplo';

export interface Turn {
  id: string;
  type: 'turn';
  cycle: number;
  /** rodada de réplica (0 para análise/revisão) */
  round: number;
  stage: Stage;
  kind: StageKind;
  provider: ProviderId;
  model: string;
  label: string;
  role: Role;
  status: 'ok' | 'erro' | 'timeout' | 'cancelado' | 'interrompido';
  error: string;
  raw: string;
  structured: Estrutura | null;
  parseWarning: string;
  startedAt: string;
  durationMs: number;
  sentFiles: SentFile[];
  imageNotice: string;
  usage?: TurnUsage;
  branchId?: string;
  checkpointId?: string;
  executionId?: number;
  partial?: boolean;
  excludedFromContext?: boolean;
  promptBreakdown?: PromptBreakdown;
  riskEscalated?: boolean;
  riskReason?: string;
  suggestMesa?: { estimatedTokens: number; reason: string };
  canExpandContext?: { estimatedTokens: number };
}

export interface ChairEvent {
  id: string;
  type: 'chair';
  cycle: number;
  kind: 'pauta' | 'diretriz';
  text: string;
  at: string;
  attachments: string[]; // nomes
  branchId?: string;
  checkpointId?: string;
}

export interface StageEvent {
  id: string;
  type: 'stage';
  cycle: number;
  stage: Stage;
  round: number;
  text: string;
  at: string;
  branchId?: string;
  checkpointId?: string;
}

export interface ReportEvent {
  id: string;
  type: 'report';
  cycle: number;
  at: string;
  report: AuditReport;
  narrative: { by: string; text: string } | null;
  branchId?: string;
  checkpointId?: string;
}

export type MeetingEvent = Turn | ChairEvent | StageEvent | ReportEvent;

export type Outcome =
  | 'Consenso alcançado'
  | 'Consenso parcial'
  | 'Divergência persistente'
  | 'Encerramento manual'
  | 'Limite de execução atingido'
  | 'Falha de um ou mais participantes'
  | 'Análise individual (sem consenso multi-IA)';

export interface AuditReport {
  cycle: number;
  outcome: Outcome;
  closeReason: string;
  participantsUsed: string[];
  consensos: { texto: string; sustentadoPor: string[]; argumentos: string[] }[];
  consensosParciais: { texto: string; concordam: string[]; divergem: string[] }[];
  divergencias: { participante: string; texto: string }[];
  mudancasDePosicao: { participante: string; de: string; para: string; motivador: string; justificativa: string }[];
  riscos: { texto: string; origem: string }[];
  verificarExternamente: { texto: string; origem: string }[];
  alertas: string[];
  falhas: { participante: string; erro: string }[];
  rodadasExecutadas: number;
  proximasAcoes: string[];
}

// ---------- Ações ----------
export type ActionStatus = 'pendente' | 'aprovada' | 'rejeitada' | 'executada' | 'falhou' | 'desfeita';
export interface ActionRecord {
  id: string;
  meetingId: string;
  cycle: number;
  proposedBy: string; // rótulo + provedor
  proposal: AcaoProposta;
  status: ActionStatus;
  resourceKey: string;
  preview: ActionPreview;
  createdAt: string;
  decidedAt: string;
  executedAt: string;
  output: string;
  backupRel: string; // relativo a backups/
  editedByChair: boolean;
  /** hash do conteúdo após a execução (detecta alteração posterior antes do rollback) */
  afterHash?: string;
  /** arquivo criado pela ação (rollback = apagar) */
  createdPath?: string;
  checkpointId?: string;
  branchId?: string;
  preHash?: string;
  postApplyHash?: string;
  preImageSha?: string;
  snapshotSkippedReason?: string;
  gitSnapshot?: string;
  reversible?: boolean;
  suggestedInverseCommand?: string;
}

export interface RollbackConflict {
  actionId: string;
  path: string;
  reason: 'diverged' | 'locked' | 'missing' | 'manual_only';
  baseContent?: string;
  expectedContent?: string;
  currentContent?: string;
}

export interface RollbackResult {
  ok: boolean;
  reverted: string[];
  conflicts: RollbackConflict[];
  skipped: string[];
  method: 'git' | 'sha256' | 'none';
}
export interface DiffLine { op: ' ' | '+' | '-'; text: string }
export interface ActionPreview {
  title: string;
  lines: DiffLine[];
  warning: string;
}
export interface ChangeLogEntry {
  seq: number;
  at: string;
  actionId: string;
  event: 'proposta' | 'aprovada' | 'rejeitada' | 'editada' | 'executada' | 'falhou' | 'desfeita';
  proposedBy: string;
  resource: string;
  detail: string;
  before: string;
  after: string;
  output: string;
  status: ActionStatus;
  /** encadeamento sha256 (evidência de adulteração) */
  prevHash?: string;
  hash?: string;
}

// ---------- Execução ----------
export interface RunSnapshot {
  meetingId: string;
  running: boolean;
  paused: boolean;
  stage: Stage | 0;
  round: number;
  cycle: number;
  startedAt: string;
  participants: { label: string; provider: ProviderId; state: ParticipantRuntimeState; role: Role | ''; elapsedMs: number }[];
  executionId?: number;
  state?: ExecutionState;
  branchId?: string;
  stateVersion?: number;
  stoppedCanResume?: boolean;
  stoppedResumeUntil?: number;
  interruptedProviders?: ProviderId[];
  budgetPaused?: { stage: string; estimatedTokens: number; limitTokens: number };
}

export interface WorkspaceMemory {
  workspaceRoot: string;
  stack: string[];
  keyPaths: string[];
  servers: string[];
  notes: string[];
  updatedAt: string;
}

export interface Playbook {
  id: string;
  title: string;
  description: string;
  category: 'servico' | 'disco' | 'build' | 'custom';
  prompt: string;
  builtin?: boolean;
}

export interface StreamChunkEvent {
  meetingId: string;
  executionId: number;
  branchId: string;
  stateVersion: number;
  turnId: string;
  provider: ProviderId;
  label: string;
  text: string;
  done?: boolean;
}

export interface MeetingDetail {
  meeting: Meeting;
  events: MeetingEvent[];
  context: ContextItem[];
  actions: ActionRecord[];
  log: ChangeLogEntry[];
  run: RunSnapshot;
  checkpoints?: Checkpoint[];
  branches?: BranchInfo[];
  activeBranchId?: string;
  stateVersion?: number;
  workspaceMemory?: WorkspaceMemory | null;
}

// ---------- Configurações ----------
export interface AppSettings {
  ownerName: string;
  autoLockMinutes: number; // 0 = desligado
  defaultLimits: MeetingLimits;
  sendOnEnter: boolean; // true: Enter envia; false: Ctrl+Enter
  providers: Record<ProviderId, ProviderPrefs>;
  panels: { left: boolean; right: boolean; bottom: boolean };
  window: { width: number; height: number; x?: number; y?: number; maximized?: boolean };
}

export interface AppState {
  firstRun: boolean;
  locked: boolean;
  ownerName: string;
  root: string;
  fallback: boolean;
  version: string;
}

export interface TerminalChunk {
  meetingId: string;
  source: string; // rótulo do participante
  provider: ProviderId | 'ssh';
  stream: 'stdout' | 'stderr' | 'info';
  text: string;
  at: number;
}

export interface WebTabInfo { id: number; title: string; url: string; loading: boolean; canBack: boolean; canForward: boolean }
export interface WebState { tabs: WebTabInfo[]; active: number }

export interface SshStatus {
  connected: boolean;
  host: string;
  username: string;
  remoteShell?: 'posix' | 'windows' | 'unknown';
  cancelable?: boolean;
}

export interface NewMeetingInput {
  name: string;
  subject: string;
  copyFrom?: string;
  workspaceRoot?: string;
}

export const DEFAULT_LIMITS: MeetingLimits = {
  maxReplyRounds: 3,
  perReplyTimeoutSec: 180,
  cycleTimeoutSec: 3600,
  contextCharBudget: 120_000,
  attachmentsMaxMb: 200,
  maxFileKb: 512,
  tokenBudgetPerCycle: 0,
  riskPatchMaxLines: 40
};
