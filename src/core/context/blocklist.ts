import { existsSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';

/** Lista de bloqueio unica compartilhada entre scanner.ts, workspace.ts, adapters.ts e redact.ts. */
export const BLOCKED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'release',
  '.next',
  'bin',
  'obj',
  '__pycache__',
  '.venv',
  'data',
  '.session-runtime',
  '.sandbox'
]);

const ENV_SAFE = new Set(['.env.example', '.env.sample', '.env.template']);

export const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(\..+)?$/i,
  /^id_[a-z0-9_-]+$/i,
  /credentials/i,
  /secret/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i
];

export function isSensitiveFileName(name: string): boolean {
  const lower = basename(name).toLowerCase();
  if (ENV_SAFE.has(lower)) return false;
  return SECRET_FILE_PATTERNS.some((re) => re.test(lower));
}

export function isBlockedDirName(name: string): boolean {
  return BLOCKED_DIRS.has(name) || BLOCKED_DIRS.has(name.toLowerCase());
}

export function parseGitignore(root: string): string[] {
  const file = join(root, '.gitignore');
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('!'));
  } catch {
    return [];
  }
}

function globToRegex(pat: string): RegExp {
  const clean = pat.replace(/\\/g, '/').replace(/\/+$/, '');
  let re = clean
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___GLOBSTAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/___GLOBSTAR___/g, '.*');
  if (clean.startsWith('/')) re = '^' + re.slice(1);
  else re = '(?:^|/)' + re;
  return new RegExp(re + '(?:$|/)', 'i');
}

export function matchesGitignore(relPath: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  for (const pat of patterns) {
    try {
      if (globToRegex(pat).test(norm)) return true;
    } catch {
      /* ignora padrao invalido */
    }
  }
  return false;
}

export function isBlockedRelPath(relPath: string, gitignorePatterns: string[] = []): { blocked: boolean; reason?: string } {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return { blocked: false };
  const parts = norm.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (isBlockedDirName(part)) {
      return { blocked: true, reason: `diretorio bloqueado (${part})` };
    }
  }
  const file = parts[parts.length - 1];
  if (file && isSensitiveFileName(file)) {
    return { blocked: true, reason: `arquivo sensivel (${file})` };
  }
  if (gitignorePatterns.length && matchesGitignore(norm, gitignorePatterns)) {
    return { blocked: true, reason: '.gitignore' };
  }
  return { blocked: false };
}

export function readOnlyBlocklistPromptNote(): string {
  return 'NAO leia nem exponha: .env* (exceto .env.example), *.pem, *.key, id_*, arquivos com credentials/secret, .npmrc, .pypirc, .netrc, node_modules, .git ou a pasta data/ do app.';
}
