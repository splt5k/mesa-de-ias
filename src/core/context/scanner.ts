import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { extname, join, relative, sep, basename } from 'node:path';
import type { ScanEntry, ScanResult } from '../../shared/types';

export const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'bin', 'obj', '__pycache__', '.venv']);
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
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) skipped.push(relative(root, full).split(sep).join('/'));
        else walk(full);
        continue;
      }
      if (!e.isFile()) continue;
      let bytes = 0;
      try {
        bytes = statSync(full).size;
      } catch {
        continue;
      }
      const cls = classify(e.name);
      const tooLarge = bytes > opts.maxFileKb * 1024;
      entries.push({
        relPath: relative(root, full).split(sep).join('/'),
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
