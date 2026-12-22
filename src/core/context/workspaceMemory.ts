import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { WorkspaceMemory } from '../../shared/types';
import { redact } from '../logging/redact';
import { readJson, writeJsonAtomic } from '../storage/atomic';
import { detectRootInfo } from './scanner';

function normalizeKey(workspaceRoot: string): string {
  const abs = resolve(workspaceRoot);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function dedupeRedact(list: string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const cleaned = redact(raw).trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/**
 * Detecta memoria curta inicial do workspace olhando apenas nomes nao-bloqueados
 * e dependencias do package.json (nunca le scripts, .env* ou segredos).
 */
export function detectWorkspaceMemory(root: string): WorkspaceMemory {
  const resolvedRoot = root ? resolve(root) : '';
  const info = detectRootInfo(resolvedRoot);
  const keyPaths = [
    ...info.rootDirs.slice(0, 12).map((d) => `${d}/`),
    ...info.keyFiles.slice(0, 12)
  ];
  return {
    workspaceRoot: redact(resolvedRoot),
    stack: dedupeRedact(info.stack),
    keyPaths: dedupeRedact(keyPaths),
    servers: [],
    notes: [],
    updatedAt: new Date().toISOString()
  };
}

/**
 * Mescla memoria existente com patch aplicando redact() em todas as strings e deduplicando listas.
 */
export function mergeWorkspaceMemory(
  existing: WorkspaceMemory | null,
  patch: Partial<WorkspaceMemory>,
  root: string
): WorkspaceMemory {
  const targetRoot = redact(root || patch.workspaceRoot || existing?.workspaceRoot || '');
  return {
    workspaceRoot: targetRoot,
    stack: dedupeRedact(patch.stack !== undefined ? patch.stack : existing?.stack),
    keyPaths: dedupeRedact(patch.keyPaths !== undefined ? patch.keyPaths : existing?.keyPaths),
    servers: dedupeRedact(patch.servers !== undefined ? patch.servers : existing?.servers),
    notes: dedupeRedact(patch.notes !== undefined ? patch.notes : existing?.notes),
    updatedAt: new Date().toISOString()
  };
}

type MemoryMap = Record<string, WorkspaceMemory>;

export class WorkspaceMemoryStore {
  private file: string;

  constructor(dir: string) {
    this.file = join(dir, 'workspace-memory.json');
  }

  private readAll(): MemoryMap {
    return readJson<MemoryMap>(this.file, {});
  }

  private writeAll(map: MemoryMap): void {
    writeJsonAtomic(this.file, map);
  }

  get(workspaceRoot: string): WorkspaceMemory | null {
    if (!workspaceRoot) return null;
    const map = this.readAll();
    const key = normalizeKey(workspaceRoot);
    return map[key] ?? null;
  }

  getOrDetect(workspaceRoot: string): WorkspaceMemory | null {
    if (!workspaceRoot) return null;
    const existing = this.get(workspaceRoot);
    if (existing) return existing;
    if (!existsSync(workspaceRoot)) return null;
    const detected = detectWorkspaceMemory(workspaceRoot);
    const map = this.readAll();
    map[normalizeKey(workspaceRoot)] = detected;
    this.writeAll(map);
    return detected;
  }

  save(workspaceRoot: string, patch: Partial<WorkspaceMemory>): WorkspaceMemory {
    if (!workspaceRoot) throw new Error('Workspace nao informado.');
    const key = normalizeKey(workspaceRoot);
    const map = this.readAll();
    const existing = map[key] ?? null;
    const merged = mergeWorkspaceMemory(existing, patch, resolve(workspaceRoot));
    map[key] = merged;
    this.writeAll(map);
    return merged;
  }
}
