import { SECRET_FILE_PATTERNS } from '../context/blocklist';

/** Redação obrigatória de segredos em logs/relatórios. */
const PATTERNS: [RegExp, string][] = [
  [/(sk-[A-Za-z0-9_-]{12,})/g, '[REDIGIDO]'],
  [/(gh[pousr]_[A-Za-z0-9]{20,})/g, '[REDIGIDO]'],
  [/(AIza[0-9A-Za-z_-]{20,})/g, '[REDIGIDO]'],
  [/(xox[baprs]-[0-9A-Za-z-]{10,})/g, '[REDIGIDO]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDIGIDO]'],
  [/("?(?:access_token|refresh_token|id_token|api[_-]?key|password|senha|passphrase|authorization)"?\s*[:=]\s*")([^"]{4,})(")/gi, '$1[REDIGIDO]$3'],
  [/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g, '$1[REDIGIDO]$2'],
  [/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, '[REDIGIDO-JWT]']
];

export { SECRET_FILE_PATTERNS };

export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export function createLogger(sink: (line: string) => void): Logger {
  const w = (lvl: string, msg: string) => sink(`${new Date().toISOString()} [${lvl}] ${redact(msg)}`);
  return { info: (m) => w('info', m), warn: (m) => w('warn', m), error: (m) => w('error', m) };
}
