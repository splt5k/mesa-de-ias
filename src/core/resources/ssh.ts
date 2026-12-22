import { Client, type ClientChannel } from 'ssh2';
import type { SshStatus } from '../../shared/types';

export interface SshCredentials { host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string }

export interface SshExecOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  executionId?: number;
  isValidExecution?: () => boolean;
}

const DEFAULT_SSH_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 1_500;
const ABORT_GRACE_MS = 5_000;

function shSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function psSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `''`)}'`;
}

/**
 * Sessão SSH compartilhada da reunião. Credenciais NUNCA são guardadas: só existem durante connect().
 * O buffer de saída (últimos ~40k caracteres) é entregue às IAs; comandos remotos só entram via fila de aprovação.
 */
export class SshSession {
  private client: Client | null = null;
  private shell: ClientChannel | null = null;
  private buf = '';
  private info: SshStatus = { connected: false, host: '', username: '' };
  private remoteShell: 'posix' | 'windows' | 'unknown' = 'unknown';
  private cancelable = false;
  constructor(private onData: (text: string) => void, private onStatus: (s: SshStatus) => void) {}

  status(): SshStatus {
    return { ...this.info, remoteShell: this.remoteShell, cancelable: this.cancelable };
  }
  buffer(): string {
    return this.buf;
  }
  private push(text: string) {
    this.buf = (this.buf + text).slice(-40_000);
    this.onData(text);
  }

  private probeRemoteShell(client: Client): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      let out = '';
      const finish = (kind: 'posix' | 'windows' | 'unknown') => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.remoteShell = kind;
        this.cancelable = kind !== 'unknown';
        resolve();
      };
      const timer = setTimeout(() => finish('unknown'), PROBE_TIMEOUT_MS);
      try {
        client.exec('echo __MESA_OS__ && uname -s 2>/dev/null || echo %OS%', (err, stream) => {
          if (err || !stream) return finish('unknown');
          const onChunk = (d: Buffer) => {
            out += d.toString('utf8');
          };
          stream.on('data', onChunk);
          stream.stderr?.on('data', onChunk);
          stream.on('error', () => finish('unknown'));
          stream.on('close', () => {
            const idx = out.indexOf('__MESA_OS__');
            if (idx < 0) return finish('unknown');
            const after = out.slice(idx + '__MESA_OS__'.length);
            if (/(?:^|\r?\n)\s*(Linux|Darwin|FreeBSD|POSIX)\s*(?:\r?\n|$)/i.test(after)) return finish('posix');
            if (/(?:^|\r?\n)\s*Windows_NT\s*(?:\r?\n|$)/i.test(after)) return finish('windows');
            finish('unknown');
          });
        });
      } catch {
        finish('unknown');
      }
    });
  }

  private fireRemoteCommand(command: string): void {
    const client = this.client;
    if (!client) return;
    try {
      client.exec(command, (err, stream) => {
        if (err || !stream) return;
        stream.on('data', () => {});
        stream.stderr?.on('data', () => {});
        stream.on('error', () => {});
      });
    } catch {
      /* ignora */
    }
  }

  connect(c: SshCredentials): Promise<void> {
    if (this.client) this.disconnect();
    return new Promise((resolve, reject) => {
      const client = new Client();
      let settled = false;
      client
        .on('ready', () => {
          client.shell({ term: 'xterm-256color', cols: 120, rows: 30 }, async (err, stream) => {
            if (err) {
              settled = true;
              client.end();
              return reject(err);
            }
            this.shell = stream;
            this.client = client;
            this.info = { connected: true, host: c.host, username: c.username };
            this.remoteShell = 'unknown';
            this.cancelable = false;
            stream.on('data', (d: Buffer) => this.push(d.toString('utf8')));
            stream.stderr?.on('data', (d: Buffer) => this.push(d.toString('utf8')));
            stream.on('close', () => this.disconnect());
            try {
              await this.probeRemoteShell(client);
            } catch {
              /* probe nao pode bloquear nem falhar connect */
            }
            this.onStatus(this.status());
            settled = true;
            resolve();
          });
        })
        .on('error', (e) => {
          if (!settled) {
            settled = true;
            reject(e);
          } else this.disconnect();
        })
        .on('close', () => {
          if (this.client === client) this.disconnect();
        })
        .connect({
          host: c.host, port: c.port || 22, username: c.username, password: c.password, privateKey: c.privateKey, passphrase: c.passphrase,
          readyTimeout: 15_000, keepaliveInterval: 15_000
        });
    });
  }

  input(data: string) {
    this.shell?.write(data);
  }

  /** Executa um comando aprovado (canal exec separado, saída capturada de forma determinística). */
  exec(command: string, optsOrTimeout: number | SshExecOptions = DEFAULT_SSH_TIMEOUT_MS): Promise<string> {
    const opts: SshExecOptions = typeof optsOrTimeout === 'number' ? { timeoutMs: optsOrTimeout } : optsOrTimeout;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_SSH_TIMEOUT_MS;
    const isInvalid = () => Boolean(opts.isValidExecution && !opts.isValidExecution());

    return new Promise((resolve, reject) => {
      if (!this.client) return reject(new Error('Sessão SSH não conectada.'));
      if (opts.signal?.aborted || isInvalid()) {
        return reject(new Error('Comando SSH cancelado antes de iniciar.'));
      }
      this.push(`\r\n$ ${command}\r\n`);

      const shellKind = this.remoteShell;
      const sec = Math.max(1, Math.ceil(timeoutMs / 1000));
      let remoteCmd = command;
      if (shellKind === 'posix') {
        remoteCmd = `setsid sh -c 'echo __MESA_PGID__=$$; exec timeout "$1" sh -c "$2"' _ ${sec} ${shSingleQuote(command)}`;
      } else if (shellKind === 'windows') {
        const psScript = `Write-Output ('__MESA_PID__=' + $PID); & cmd.exe /d /s /c ${psSingleQuote(command)}`;
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
        remoteCmd = `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
      }

      let settled = false;
      let aborted = false;
      let timedOut = false;
      let capturedId: string | null = null;
      let markerBuf = '';
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let activeStream: ClientChannel | null = null;

      const verifyHint = () => {
        if (shellKind === 'posix' && capturedId) return `ps -p ${capturedId}`;
        if (shellKind === 'windows' && capturedId) return `tasklist /FI "PID eq ${capturedId}"`;
        return shellKind === 'windows' ? 'verifique manualmente com tasklist no host remoto' : 'verifique manualmente com ps aux no host remoto';
      };

      const cleanup = () => {
        clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        if (graceTimer) clearTimeout(graceTimer);
        opts.signal?.removeEventListener('abort', onAbort);
      };

      const sendTermination = () => {
        if (shellKind === 'posix' && capturedId) {
          this.fireRemoteCommand(`kill -TERM -${capturedId} 2>/dev/null || true`);
          killTimer = setTimeout(() => {
            if (!settled && capturedId) this.fireRemoteCommand(`kill -KILL -${capturedId} 2>/dev/null || true`);
          }, 3_000);
        } else if (shellKind === 'windows') {
          try { activeStream?.write('\x03'); } catch { /* ignora */ }
          if (capturedId) this.fireRemoteCommand(`taskkill /PID ${capturedId} /T /F`);
        }
      };

      const onAbort = () => {
        if (aborted || settled) return;
        aborted = true;
        if (shellKind === 'unknown') {
          settled = true;
          cleanup();
          try { activeStream?.close(); } catch { /* ignora */ }
          reject(new Error(`unknownRemote: shell remoto nao permite cancelamento garantido; ${verifyHint()}`));
          return;
        }
        sendTermination();
        graceTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          try { activeStream?.close(); } catch { /* ignora */ }
          reject(new Error(`unknownRemote: comando SSH nao encerrou em ${ABORT_GRACE_MS / 1000}s apos cancelamento; verifique com: ${verifyHint()}`));
        }, ABORT_GRACE_MS);
      };

      const timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        sendTermination();
        settled = true;
        cleanup();
        try { activeStream?.close(); } catch { /* ignora */ }
        reject(new Error(`Comando excedeu ${timeoutMs / 1000}s`));
      }, timeoutMs);

      if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });

      this.client.exec(remoteCmd, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
          return;
        }
        activeStream = stream;
        if (aborted || isInvalid()) {
          try { stream.close(); } catch { /* ignora */ }
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error(`unknownRemote: comando SSH cancelado antes de iniciar stream; ${verifyHint()}`));
          }
          return;
        }
        let out = '';
        const stripMarker = (chunk: string): string => {
          if (shellKind === 'unknown' || capturedId) return chunk;
          markerBuf += chunk;
          const re = shellKind === 'posix' ? /__MESA_PGID__=(\d+)\r?\n?/ : /__MESA_PID__=(\d+)\r?\n?/;
          const m = markerBuf.match(re);
          if (m) {
            capturedId = m[1];
            const cleaned = markerBuf.replace(re, '');
            markerBuf = '';
            return cleaned;
          }
          if (markerBuf.length > 128 || markerBuf.includes('\n')) {
            const flushed = markerBuf;
            markerBuf = '';
            return flushed;
          }
          return '';
        };
        const add = (d: Buffer) => {
          if (aborted || timedOut || settled || isInvalid()) return;
          const s = stripMarker(d.toString('utf8'));
          if (!s) return;
          out += s;
          this.push(s.replace(/\n/g, '\r\n'));
        };
        stream.on('data', add);
        stream.stderr.on('data', add);
        stream.on('close', (code: number | null) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (aborted) {
            return reject(new Error(`Comando SSH cancelado (${verifyHint()}).`));
          }
          if (isInvalid()) {
            return reject(new Error('Execucao SSH invalidada.'));
          }
          if (markerBuf) {
            out += markerBuf;
            this.push(markerBuf.replace(/\n/g, '\r\n'));
            markerBuf = '';
          }
          resolve(`${out.slice(-20_000)}\n[código de saída ${code ?? '?'}]`);
        });
      });
    });
  }

  disconnect() {
    const was = this.info.connected;
    try {
      this.shell?.end();
      this.client?.end();
    } catch {
      /* ignora */
    }
    this.shell = null;
    this.client = null;
    this.remoteShell = 'unknown';
    this.cancelable = false;
    this.info = { connected: false, host: '', username: '' };
    if (was) this.onStatus(this.status());
  }
}
