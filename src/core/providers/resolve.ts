import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve as pathResolve } from 'node:path';
import type { ProviderAdapter, ResolvedCli } from './types';

export interface ResolveOptions {
  cliDir: string; // runtime/clis
  allowPath: boolean;
  /** executável Node (Electron em ELECTRON_RUN_AS_NODE=1, ou node em testes) */
  nodeExec: string;
  nodeIsElectron: boolean;
  /** injetável em testes */
  whereFn?: (name: string) => string[];
}

const isJs = (p: string) => /\.(c|m)?js$/i.test(p);

function nodeCli(script: string, o: ResolveOptions, source: 'runtime' | 'path'): ResolvedCli {
  return {
    command: o.nodeExec,
    prefixArgs: [script],
    env: o.nodeIsElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    displayPath: script,
    source
  };
}

function exeCli(exe: string, source: 'runtime' | 'path'): ResolvedCli {
  return { command: exe, prefixArgs: [], env: {}, displayPath: exe, source };
}

function findFirst(dir: string, names: string[], depth = 3): string | null {
  if (!existsSync(dir)) return null;
  for (const n of names) {
    const p = join(dir, n);
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  if (depth <= 0) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name !== 'node_modules') {
      const r = findFirst(join(dir, e.name), names, depth - 1);
      if (r) return r;
    }
  }
  return null;
}

export function defaultWhere(name: string): string[] {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return [];
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Extrai o alvo real de um shim .cmd do npm (node_modules\...\x.exe|js). */
export function targetFromCmdShim(cmdPath: string): string | null {
  try {
    const txt = readFileSync(cmdPath, 'utf8');
    const m = txt.match(/"%dp0%\\([^"]+\.(?:exe|c?js|mjs))"/i) || txt.match(/%dp0%\\(node_modules\\[^\s"]+\.(?:exe|c?js|mjs))/i);
    if (!m) return null;
    const t = pathResolve(dirname(cmdPath), m[1]);
    return existsSync(t) ? t : null;
  } catch {
    return null;
  }
}

export function resolveCli(adapter: ProviderAdapter, o: ResolveOptions): ResolvedCli | null {
  // 1) runtime/clis/<id>
  const dir = join(o.cliDir, adapter.runtimeSubdir);
  const hit = findFirst(dir, [...adapter.exeNames.map((n) => `${n}.exe`), 'cli.js', 'index.js', 'gemini.js'], 4);
  if (hit) return isJs(hit) ? nodeCli(hit, o, 'runtime') : exeCli(hit, 'runtime');
  const bundle = findFirst(dir, ['package.json'], 0);
  if (bundle) {
    try {
      const pkg = JSON.parse(readFileSync(bundle, 'utf8')) as { bin?: string | Record<string, string> };
      const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin ? Object.values(pkg.bin)[0] : '';
      if (rel && existsSync(join(dir, rel))) return isJs(rel) ? nodeCli(join(dir, rel), o, 'runtime') : exeCli(join(dir, rel), 'runtime');
    } catch {
      /* ignora */
    }
  }
  if (!o.allowPath) return null;
  // 2) PATH
  const where = o.whereFn ?? defaultWhere;
  for (const n of adapter.exeNames) {
    for (const p of where(n)) {
      const low = p.toLowerCase();
      if (low.endsWith('.exe')) return exeCli(p, 'path');
      if (low.endsWith('.cmd') || low.endsWith('.bat')) {
        const t = targetFromCmdShim(p);
        if (t) return isJs(t) ? nodeCli(t, o, 'path') : exeCli(t, 'path');
      }
      if (!low.includes('.') && existsSync(p + '.cmd')) {
        const t = targetFromCmdShim(p + '.cmd');
        if (t) return isJs(t) ? nodeCli(t, o, 'path') : exeCli(t, 'path');
      }
    }
  }
  return null;
}
