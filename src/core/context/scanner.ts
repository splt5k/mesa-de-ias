import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { extname, join, relative, sep, basename } from 'node:path';
import type { ScanEntry, ScanResult, WorkspaceMemory } from '../../shared/types';
import { redact } from '../logging/redact';
import { BLOCKED_DIRS, isBlockedDirName, isBlockedRelPath, isSensitiveFileName, parseGitignore } from './blocklist';

export const SKIP_DIRS = BLOCKED_DIRS;
export const TEXT_EXT = new Set([
  '.txt', '.md', '.json', '.yaml', '.yml', '.csv', '.xml', '.toml', '.ini', '.log',
  '.ts', '.tsx', '.js', '.jsx', '.py', '.cs', '.java', '.go', '.rs', '.sql', '.html', '.css', '.ps1', '.sh'
]);
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export type FileClass = 'texto' | 'imagem' | 'nao_suportado';

export function classify(name: string): FileClass {
  const lower = name.toLowerCase();
  if (lower.endsWith('.env.example')) return 'texto';
  const ext = extname(lower);
  if (TEXT_EXT.has(ext)) return 'texto';
  if (IMAGE_EXT.has(ext)) return 'imagem';
  return 'nao_suportado';
}

export const UNSUPPORTED_NOTE = 'Formato não suportado no MVP (não enviado)';
export const SENSITIVE_BLOCKED_NOTE = 'Arquivo sensivel bloqueado por seguranca (nao enviado)';

/** Detecta binário olhando os primeiros bytes (NUL). */
export function looksBinary(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, 4096, 0);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
  } finally {
    closeSync(fd);
  }
}

export function scanFolder(root: string, opts: { maxFileKb: number; maxEntries?: number }): ScanResult {
  const entries: ScanEntry[] = [];
  const skipped: string[] = [];
  const cap = opts.maxEntries ?? 5000;
  const gitignore = parseGitignore(root);
  const walk = (dir: string) => {
    let ents: import('node:fs').Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (entries.length >= cap) return;
      const full = join(dir, e.name);
      const relPath = relative(root, full).split(sep).join('/');
      if (e.isDirectory()) {
        if (isBlockedDirName(e.name) || isBlockedRelPath(relPath, gitignore).blocked) {
          skipped.push(relPath);
        } else {
          walk(full);
        }
        continue;
      }
      if (!e.isFile()) continue;
      if (isSensitiveFileName(e.name)) {
        let bytes = 0;
        try {
          bytes = statSync(full).size;
        } catch {
          bytes = 0;
        }
        entries.push({
          relPath,
          name: basename(full),
          bytes,
          supported: false,
          tooLarge: false,
          note: SENSITIVE_BLOCKED_NOTE
        });
        continue;
      }
      if (isBlockedRelPath(relPath, gitignore).blocked) {
        continue;
      }
      let bytes = 0;
      try {
        bytes = statSync(full).size;
      } catch {
        continue;
      }
      const cls = classify(e.name);
      const tooLarge = bytes > opts.maxFileKb * 1024;
      entries.push({
        relPath,
        name: basename(full),
        bytes,
        supported: cls !== 'nao_suportado' && !tooLarge,
        tooLarge,
        note: cls === 'nao_suportado' ? UNSUPPORTED_NOTE : tooLarge ? `Acima do limite de ${opts.maxFileKb} KB (não enviado)` : ''
      });
    }
  };
  walk(root);
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { root, entries, skippedDirs: skipped };
}

const KEY_FILE_RE = /^(?:readme(?:\.[a-z0-9]+)?|package\.json|tsconfig(?:\.[a-z0-9_-]+)?\.json|docker-compose(?:\.[a-z0-9_-]+)?\.ya?ml|compose(?:\.[a-z0-9_-]+)?\.ya?ml|dockerfile(?:\.[a-z0-9_-]+)?|pyproject\.toml|requirements\.txt|cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|composer\.json|vite\.config\.[a-z]+|electron\.vite\.config\.[a-z]+|makefile|.*\.(?:csproj|sln))$/i;

export interface RootDetection {
  stack: string[];
  rootDirs: string[];
  keyFiles: string[];
}

/**
 * Inspeciona apenas a raiz (nomes nao-bloqueados e dependencias do package.json, sem ler .env* ou segredos).
 */
export function detectRootInfo(root: string): RootDetection {
  const stack: string[] = [];
  const addStack = (label: string) => {
    if (!stack.includes(label)) stack.push(label);
  };
  const rootDirs: string[] = [];
  const keyFiles: string[] = [];
  if (!root || !existsSync(root)) return { stack, rootDirs, keyFiles };

  const gitignore = parseGitignore(root);
  let ents: import('node:fs').Dirent[] = [];
  try {
    ents = readdirSync(root, { withFileTypes: true });
  } catch {
    return { stack, rootDirs, keyFiles };
  }

  const namesLower = new Set<string>();
  for (const e of ents) {
    if (e.isDirectory()) {
      if (!isBlockedDirName(e.name) && !isBlockedRelPath(e.name, gitignore).blocked) {
        rootDirs.push(e.name);
      }
      continue;
    }
    if (!e.isFile()) continue;
    if (isSensitiveFileName(e.name) || isBlockedRelPath(e.name, gitignore).blocked) continue;
    namesLower.add(e.name.toLowerCase());
    if (KEY_FILE_RE.test(e.name)) keyFiles.push(e.name);
  }

  if (namesLower.has('package.json')) {
    addStack('Node.js');
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {})
      ]);
      if (deps.has('typescript') || namesLower.has('tsconfig.json')) addStack('TypeScript');
      if (deps.has('electron')) addStack('Electron');
      if (deps.has('react')) addStack('React');
      if (deps.has('vite') || deps.has('electron-vite')) addStack('Vite');
    } catch {
      if (namesLower.has('tsconfig.json')) addStack('TypeScript');
    }
  } else if (namesLower.has('tsconfig.json')) {
    addStack('TypeScript');
  }

  if (namesLower.has('pyproject.toml') || namesLower.has('requirements.txt')) addStack('Python');
  if (namesLower.has('cargo.toml')) addStack('Rust');
  if (namesLower.has('go.mod')) addStack('Go');
  if (namesLower.has('pom.xml') || namesLower.has('build.gradle') || namesLower.has('build.gradle.kts')) addStack('Java');
  for (const n of namesLower) {
    if (n.endsWith('.csproj') || n.endsWith('.sln')) {
      addStack('.NET');
      break;
    }
  }
  if (namesLower.has('composer.json')) addStack('PHP');
  for (const n of namesLower) {
    if (n === 'dockerfile' || n.startsWith('dockerfile.') || /^docker-compose(\.[a-z0-9_-]+)?\.ya?ml$/.test(n) || /^compose(\.[a-z0-9_-]+)?\.ya?ml$/.test(n)) {
      addStack('Docker');
      break;
    }
  }

  rootDirs.sort((a, b) => a.localeCompare(b));
  keyFiles.sort((a, b) => a.localeCompare(b));
  return { stack, rootDirs, keyFiles };
}

/**
 * Gera manifesto compacto do workspace (padrao ate 40 linhas) sem ler segredos/.env*.
 */
export function buildWorkspaceManifest(root: string, opts?: { maxLines?: number; memory?: WorkspaceMemory | null }): string {
  const maxLines = Math.max(1, opts?.maxLines ?? 40);
  const info = detectRootInfo(root);
  const mem = opts?.memory ?? null;
  if (!info.stack.length && !info.rootDirs.length && !info.keyFiles.length && !mem) return '';

  const lines: string[] = [];
  lines.push(`Workspace: ${root || '(nao definido)'}`);

  const stackSet = new Set([...(info.stack ?? []), ...(mem?.stack ?? [])]);
  if (stackSet.size) lines.push(`Stack: ${[...stackSet].join(', ')}`);

  if (info.rootDirs.length) {
    lines.push('Pastas raiz:');
    for (const d of info.rootDirs.slice(0, 12)) lines.push(`- ${d}/`);
    if (info.rootDirs.length > 12) lines.push(`- (+${info.rootDirs.length - 12} pastas)`);
  }

  if (info.keyFiles.length) {
    lines.push('Arquivos-chave:');
    for (const f of info.keyFiles.slice(0, 12)) lines.push(`- ${f}`);
    if (info.keyFiles.length > 12) lines.push(`- (+${info.keyFiles.length - 12} arquivos)`);
  }

  if (mem) {
    if (mem.servers?.length) lines.push(`Servidores: ${mem.servers.join(', ')}`);
    if (mem.keyPaths?.length) lines.push(`Paths chave: ${mem.keyPaths.slice(0, 8).join(', ')}`);
    if (mem.notes?.length) {
      lines.push('Notas do workspace:');
      for (const n of mem.notes.slice(0, 6)) lines.push(`- ${n}`);
    }
  }

  const redactedLines = redact(lines.join('\n')).split(/\r?\n/);
  if (redactedLines.length > maxLines) {
    return redactedLines.slice(0, maxLines).join('\n');
  }
  return redactedLines.join('\n');
}
