import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

export interface RunOptions {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  stdin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onData?: (stream: 'stdout' | 'stderr', text: string) => void;
  maxBuffer?: number;
  executionId?: number;
  isValidExecution?: () => boolean;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
}

const live = new Set<number>();

/** Encerra a árvore completa de processos (Windows: taskkill /T /F). */
export function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    /* já encerrado */
  }
  live.delete(pid);
}

export function killAllChildren(): void {
  for (const pid of [...live]) killTree(pid);
}
export function liveChildCount(): number {
  return live.size;
}

export function runProcess(opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const max = opts.maxBuffer ?? 16 * 1024 * 1024;
    let child: ChildProcess;
    try {
      child = spawn(opts.command, opts.args, {
        cwd: opts.cwd,
        env: { ...process.env, ...(opts.env ?? {}) },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      });
    } catch (e) {
      resolve({ stdout, stderr, exitCode: null, timedOut, cancelled, spawnError: (e as Error).message });
      return;
    }
    if (child.pid) live.add(child.pid);
    const finish = (code: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (child.pid) live.delete(child.pid);
      resolve({ stdout, stderr, exitCode: code, timedOut, cancelled, spawnError });
    };
    const onAbort = () => {
      if (cancelled || settled) return;
      cancelled = true;
      try { child.stdin?.destroy(); } catch { /* ignora */ }
      try { child.stdout?.destroy(); } catch { /* ignora */ }
      try { child.stderr?.destroy(); } catch { /* ignora */ }
      killTree(child.pid);
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, opts.timeoutMs)
      : (undefined as unknown as NodeJS.Timeout);
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (cancelled || (opts.isValidExecution && !opts.isValidExecution())) return;
      if (stdout.length < max) stdout += d;
      opts.onData?.('stdout', d);
    });
    child.stderr?.on('data', (d: string) => {
      if (cancelled || (opts.isValidExecution && !opts.isValidExecution())) return;
      if (stderr.length < max) stderr += d;
      opts.onData?.('stderr', d);
    });
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
    child.stdin?.on('error', () => {});
    if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
    else child.stdin?.end();
  });
}
