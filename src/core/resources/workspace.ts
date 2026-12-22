import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isBlockedDirName, isBlockedRelPath, parseGitignore } from '../context/blocklist';

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

export function isInside(root: string, target: string): boolean {
  const r = norm(resolve(root));
  const t = norm(resolve(target));
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep);
}

function nearestExisting(p: string): string {
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return cur;
}

/**
 * Resolve um caminho do workspace garantindo que permanece DENTRO da raiz
 * (bloqueia `..`, caminhos absolutos externos e escapes por symlink/junction).
 */
export function resolveInside(root: string, p: string): string {
  if (!root) throw new Error('Workspace não definido para esta reunião.');
  const rootAbs = resolve(root);
  const candidate = isAbsolute(p) ? resolve(p) : resolve(rootAbs, p);
  if (!isInside(rootAbs, candidate)) throw new Error(`Caminho fora do workspace autorizado: ${p}`);
  // symlink/junction: o ancestral existente mais próximo, resolvido, também deve estar dentro da raiz real
  const realRoot = realpathSync(rootAbs);
  const realAnc = realpathSync(nearestExisting(candidate));
  if (!isInside(realRoot, realAnc)) throw new Error(`Caminho escapa do workspace via link simbólico: ${p}`);
  return candidate;
}

export function listWorkspace(root: string, max = 300): string[] {
  if (!root || !existsSync(root)) return [];
  const out: string[] = [];
  const gitignore = parseGitignore(root);
  const walk = (dir: string, depth: number) => {
    if (out.length >= max || depth > 6) return;
    let ents: import('node:fs').Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (out.length >= max) return;
      const full = join(dir, e.name);
      const rel = relative(root, full).split(sep).join('/');
      if (e.isDirectory()) {
        if (!isBlockedDirName(e.name) && !isBlockedRelPath(rel, gitignore).blocked) {
          walk(full, depth + 1);
        }
      } else if (!isBlockedRelPath(rel, gitignore).blocked) {
        out.push(rel);
      }
    }
  };
  walk(root, 0);
  return out;
}

export function statSafe(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}
