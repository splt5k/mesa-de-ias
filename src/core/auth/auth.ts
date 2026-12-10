import { randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readJson, writeJsonAtomic } from '../storage/atomic';

export interface AuthConfig {
  version: 1;
  ownerName: string;
  /** hash scrypt da senha (nunca texto puro) */
  passHash: string;
  passSalt: string;
  /** salt separado para derivar a chave do cofre */
  vaultSalt: string;
  settings: Record<string, unknown>;
}

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hashPassword = (pw: string, salt: Buffer) => scryptSync(pw, salt, 64, SCRYPT);
const deriveKey = (pw: string, salt: Buffer) => scryptSync(pw, salt, 32, SCRYPT);

export function validateNewPassword(pw: string): string | null {
  if (pw.length < 6) return 'A senha deve ter ao menos 6 caracteres.';
  return null;
}

/** Caches/histórico das CLIs que não são credencial (evita inflar o cofre; ex.: conversas e binários do agy). */
// com USERPROFILE redirecionado o Windows cria AppData/INetCache etc. no perfil isolado (pastas protegidas, EPERM): nunca entram no cofre
const VAULT_SKIP_SYS = /^[^/]+\/(AppData|Application Data|Local Settings|Cookies|NetHood|PrintHood|Recent|SendTo|Start Menu|Templates|My Documents|Documents|Downloads|Desktop)(\/|$)/i;
const VAULT_SKIP = /(^|\/)\.gemini\/antigravity-cli\/(conversations|brain|cache|log|bin|builtin|updater|tmp|crashes|daemon|voice_chats)$/;

export class AuthService {
  private key: Buffer | null = null;
  constructor(private configFile: string, private sessionsDir: string, private runtimeDir: string) {}

  isFirstRun(): boolean {
    return !existsSync(this.configFile);
  }
  isUnlocked(): boolean {
    return this.key !== null;
  }
  readConfig(): AuthConfig | null {
    return existsSync(this.configFile) ? readJson<AuthConfig | null>(this.configFile, null) : null;
  }
  ownerName(): string {
    return this.readConfig()?.ownerName ?? '';
  }
  private vaultFile() {
    return join(this.sessionsDir, 'vault.enc');
  }
  runtimePath(): string {
    return this.runtimeDir;
  }

  setup(name: string, password: string): void {
    const err = validateNewPassword(password);
    if (err) throw new Error(err);
    if (!name.trim()) throw new Error('Informe o nome do proprietário.');
    const salt = randomBytes(16);
    const cfg: AuthConfig = {
      version: 1,
      ownerName: name.trim(),
      passHash: hashPassword(password, salt).toString('hex'),
      passSalt: salt.toString('hex'),
      vaultSalt: randomBytes(16).toString('hex'),
      settings: {}
    };
    writeJsonAtomic(this.configFile, cfg);
    this.key = deriveKey(password, Buffer.from(cfg.vaultSalt, 'hex'));
    mkdirSync(this.runtimeDir, { recursive: true });
  }

  verify(password: string): boolean {
    const cfg = this.readConfig();
    if (!cfg) return false;
    const expected = Buffer.from(cfg.passHash, 'hex');
    const got = hashPassword(password, Buffer.from(cfg.passSalt, 'hex'));
    return expected.length === got.length && timingSafeEqual(expected, got);
  }

  /** Desbloqueia: valida senha, deriva chave e restaura o cofre em data/.session-runtime. */
  unlock(password: string): boolean {
    if (!this.verify(password)) return false;
    const cfg = this.readConfig()!;
    this.key = deriveKey(password, Buffer.from(cfg.vaultSalt, 'hex'));
    this.restoreVault();
    return true;
  }

  /** Re-criptografa a sessão em repouso e apaga o diretório descriptografado. */
  lock(): void {
    if (this.key) this.persistVault();
    this.wipeRuntime();
    this.key = null;
  }

  /** Apaga as sessões em claro; CLIs filhas podem segurar a pasta por instantes (EPERM no Windows), então tenta de novo antes de falhar. */
  wipeRuntime(): void {
    for (let i = 0; ; i++) {
      try {
        rmSync(this.runtimeDir, { recursive: true, force: true });
        return;
      } catch (e) {
        if (i >= 8) {
          // pastas de sistema criadas no perfil isolado (junctions/ACL) resistem ao rmSync: tenta o rmdir do Windows
          try { execFileSync('cmd.exe', ['/d', '/c', 'rd', '/s', '/q', this.runtimeDir], { stdio: 'ignore', timeout: 20000, windowsHide: true }); } catch { /* segue */ }
          if (!existsSync(this.runtimeDir)) return;
          throw e;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    }
  }

  /** Resíduo de fechamento abrupto: se o runtime existir na inicialização, não temos a chave; descarta-se (o cofre anterior permanece). */
  cleanupStaleRuntime(): boolean {
    if (existsSync(this.runtimeDir) && !this.key) {
      this.wipeRuntime();
      return true;
    }
    return false;
  }

  updateProfile(currentPassword: string, opts: { name?: string; newPassword?: string }): void {
    if (!this.verify(currentPassword)) throw new Error('Senha atual incorreta.');
    const cfg = this.readConfig()!;
    if (opts.name?.trim()) cfg.ownerName = opts.name.trim();
    if (opts.newPassword) {
      const err = validateNewPassword(opts.newPassword);
      if (err) throw new Error(err);
      if (this.key) this.persistVault(); // garante que o runtime atual está salvo
      const salt = randomBytes(16);
      cfg.passSalt = salt.toString('hex');
      cfg.passHash = hashPassword(opts.newPassword, salt).toString('hex');
      cfg.vaultSalt = randomBytes(16).toString('hex');
      writeJsonAtomic(this.configFile, cfg);
      this.key = deriveKey(opts.newPassword, Buffer.from(cfg.vaultSalt, 'hex'));
      this.persistVault(); // re-criptografa com a nova chave
      return;
    }
    writeJsonAtomic(this.configFile, cfg);
  }

  /** Redefinição local explícita: apaga hash e cofre; reuniões permanecem. */
  resetLocalAccess(): void {
    rmSync(this.configFile, { force: true });
    rmSync(this.vaultFile(), { force: true });
    this.wipeRuntime();
    this.key = null;
  }

  // ---------- cofre ----------
  persistVault(): void {
    if (!this.key) throw new Error('Cofre bloqueado.');
    mkdirSync(this.sessionsDir, { recursive: true });
    const files: { p: string; b: string }[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      let names: string[];
      try { names = readdirSync(dir); } catch { return; } // pasta protegida/ilegível: ignora em vez de derrubar o cofre
      for (const name of names) {
        const full = join(dir, name);
        const rel = relative(this.runtimeDir, full).split(sep).join('/');
        try {
          const st = statSync(full);
          if (st.isDirectory()) {
            if (!VAULT_SKIP.test(rel) && !VAULT_SKIP_SYS.test(rel)) walk(full);
          }
          else if (st.size < 20 * 1024 * 1024 && !name.endsWith('.lock')) {
            files.push({ p: rel, b: readFileSync(full).toString('base64') });
          }
        } catch { /* entrada inacessível: não faz parte da credencial */ }
      }
    };
    walk(this.runtimeDir);
    const plain = gzipSync(Buffer.from(JSON.stringify({ v: 1, files }), 'utf8'));
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    const out = Buffer.concat([Buffer.from('MESAV1'), iv, c.getAuthTag(), enc]);
    const tmp = this.vaultFile() + '.tmp';
    writeFileSync(tmp, out);
    renameSync(tmp, this.vaultFile());
  }

  restoreVault(): void {
    this.wipeRuntime();
    mkdirSync(this.runtimeDir, { recursive: true });
    if (!existsSync(this.vaultFile()) || !this.key) return;
    const buf = readFileSync(this.vaultFile());
    if (buf.subarray(0, 6).toString() !== 'MESAV1') throw new Error('Formato de cofre desconhecido.');
    const iv = buf.subarray(6, 18);
    const tag = buf.subarray(18, 34);
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    const plain = gunzipSync(Buffer.concat([d.update(buf.subarray(34)), d.final()]));
    const { files } = JSON.parse(plain.toString('utf8')) as { files: { p: string; b: string }[] };
    for (const f of files) {
      const target = join(this.runtimeDir, ...f.p.split('/'));
      if (!target.startsWith(this.runtimeDir)) continue; // proteção contra path traversal
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(f.b, 'base64'));
    }
  }

  vaultExists(): boolean {
    return existsSync(this.vaultFile());
  }
  vaultFilePath(): string {
    return this.vaultFile();
  }
}
