import type { Effort, ProviderCapabilities, ProviderId, ConnectionState, ProviderQuota, TurnUsage } from '../../shared/types';

export interface ProviderEnvCtx {
  /** diretório de sessão isolada (data/.session-runtime/<id>) ou '' para modo sistema */
  sessionDir: string;
  /** diretório de trabalho vazio e exclusivo da chamada */
  sandboxDir: string;
  /** CLI resolvida */
  cli: ResolvedCli | null;
}

export interface ResolvedCli {
  /** executável a rodar (claude.exe, codex.exe ou o próprio Electron/Node para scripts JS) */
  command: string;
  /** args prefixados (ex.: caminho do script JS) */
  prefixArgs: string[];
  env: Record<string, string>;
  displayPath: string;
  source: 'runtime' | 'path';
}

export type NormalizedStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'usage'; usage: TurnUsage }
  | { type: 'tool'; name: string; status: string }
  | { type: 'done'; text?: string; usage?: TurnUsage; error?: string };

export interface InvokeRequest {
  prompt: string;
  model: string;
  effort: Effort | '';
  /** caminhos absolutos de imagens (cópias de snapshot) */
  images: { path: string; mime: string; base64?: string }[];
  /** JSON Schema do formato esperado (nativo da CLI quando suportado) */
  schema?: object;
  timeoutMs: number;
  signal?: AbortSignal;
  onData?: (stream: 'stdout' | 'stderr' | 'info', text: string) => void;
  readOnlyWorkspace?: string;
  executionId?: number;
  isValidExecution?: () => boolean;
  onStreamEvent?: (ev: NormalizedStreamEvent) => void;
  sessionId?: string;
  resumeSession?: boolean;
}

export interface InvokeResult {
  ok: boolean;
  text: string;
  error?: string;
  timedOut?: boolean;
  cancelled?: boolean;
  exitCode?: number | null;
  stderr?: string;
  usage?: TurnUsage;
  sessionId?: string;
}

export interface ProviderStatusResult {
  state: ConnectionState;
  version: string;
  account: string;
  detail: string;
  quota?: ProviderQuota;
  /** Modelos descobertos dinamicamente pela CLI (ex.: `agy models`). */
  availableModels?: string[];
}

export interface ProviderAdapter {
  id: ProviderId;
  label: string;
  capabilities: ProviderCapabilities;
  sessionPortability: string;
  defaultModels: string[];
  /** nome(s) do executável no PATH e subpasta em runtime/clis */
  exeNames: string[];
  runtimeSubdir: string;
  status(ctx: ProviderEnvCtx): Promise<ProviderStatusResult>;
  parseStreamLine?(line: string): NormalizedStreamEvent[];
  buildInvocation(ctx: ProviderEnvCtx, req: InvokeRequest): {
    args: string[];
    stdin: string;
    env: Record<string, string>;
    parse: (stdout: string, stderr: string) => { text: string; error?: string; usage?: TurnUsage; sessionId?: string };
    parseStreamLine?(line: string): NormalizedStreamEvent[];
  };
  /** comando para abrir o fluxo oficial de login */
  loginArgs(): string[];
  logoutArgs(): string[] | null;
  /** variável de ambiente que isola a sessão */
  sessionEnv(sessionDir: string): Record<string, string>;
  /** arquivos de configuração a escrever no diretório de sessão (ex.: settings do Gemini) */
  prepareSessionDir?(sessionDir: string): void;
}
