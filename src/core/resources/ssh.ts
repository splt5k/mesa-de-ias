import { Client, type ClientChannel } from 'ssh2';
import type { SshStatus } from '../../shared/types';

export interface SshCredentials { host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string }

/**
 * Sessão SSH compartilhada da reunião. Credenciais NUNCA são guardadas: só existem durante connect().
 * O buffer de saída (últimos ~40k caracteres) é entregue às IAs; comandos remotos só entram via fila de aprovação.
 */
export class SshSession {
  private client: Client | null = null;
  private shell: ClientChannel | null = null;
  private buf = '';
  private info: SshStatus = { connected: false, host: '', username: '' };
  constructor(private onData: (text: string) => void, private onStatus: (s: SshStatus) => void) {}

  status(): SshStatus {
    return { ...this.info };
  }
  buffer(): string {
    return this.buf;
  }
  private push(text: string) {
    this.buf = (this.buf + text).slice(-40_000);
    this.onData(text);
  }

  connect(c: SshCredentials): Promise<void> {
    if (this.client) this.disconnect();
    return new Promise((resolve, reject) => {
      const client = new Client();
      let settled = false;
      client
        .on('ready', () => {
          client.shell({ term: 'xterm-256color', cols: 120, rows: 30 }, (err, stream) => {
            if (err) {
              settled = true;
              client.end();
              return reject(err);
            }
            this.shell = stream;
            this.client = client;
            this.info = { connected: true, host: c.host, username: c.username };
            stream.on('data', (d: Buffer) => this.push(d.toString('utf8')));
            stream.stderr?.on('data', (d: Buffer) => this.push(d.toString('utf8')));
            stream.on('close', () => this.disconnect());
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
  exec(command: string, timeoutMs = 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!this.client) return reject(new Error('Sessão SSH não conectada.'));
      this.push(`\r\n$ ${command}\r\n`);
      this.client.exec(command, (err, stream) => {
        if (err) return reject(err);
        let out = '';
        const t = setTimeout(() => {
          stream.close();
          reject(new Error(`Comando excedeu ${timeoutMs / 1000}s`));
        }, timeoutMs);
        const add = (d: Buffer) => {
          const s = d.toString('utf8');
          out += s;
          this.push(s.replace(/\n/g, '\r\n'));
        };
        stream.on('data', add);
        stream.stderr.on('data', add);
        stream.on('close', (code: number | null) => {
          clearTimeout(t);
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
    this.info = { connected: false, host: '', username: '' };
    if (was) this.onStatus(this.status());
  }
}
