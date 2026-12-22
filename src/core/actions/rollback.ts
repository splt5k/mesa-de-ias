import { execFileSync } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import type { RollbackConflict, RollbackResult } from '../../shared/types';
import { writeJsonAtomic } from '../storage/atomic';
import { resolveInside } from '../resources/workspace';

export const MAX_PREIMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const GIT_HASH_RE = /^[0-9a-f]{40,64}$/i;
const RETRY_DELAYS_MS = [50, 100, 200];

export function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function sha256Buf(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function readFirstBytes(filePath: string, maxBytes: number): Buffer {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return n === buf.length ? buf : buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

export function isGitRepo(root: string): boolean {
  if (!root || !existsSync(root)) return false;
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: root,
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8'
    });
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Cria um snapshot Git sem alterar working tree nem index.
 * Se houver mudancas locais, usa `git stash create`; se estiver limpo, usa `git write-tree`.
 */
export function createGitSnapshot(root: string): string | undefined {
  if (!isGitRepo(root)) return undefined;
  try {
    const stash = execFileSync('git', ['stash', 'create'], {
      cwd: root,
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8'
    }).trim();
    if (stash && GIT_HASH_RE.test(stash)) return stash;
  } catch {
    // segue para git write-tree
  }
  try {
    const tree = execFileSync('git', ['write-tree'], {
      cwd: root,
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8'
    }).trim();
    if (tree && GIT_HASH_RE.test(tree)) return tree;
  } catch {
    return undefined;
  }
  return undefined;
}

export function restoreGitFiles(root: string, snapshot: string, relPaths: string[]): RollbackResult {
  if (!snapshot || !relPaths.length) {
    return { ok: true, reverted: [], conflicts: [], skipped: [], method: 'git' };
  }
  if (!GIT_HASH_RE.test(snapshot)) {
    return {
      ok: false,
      reverted: [],
      conflicts: relPaths.map((p) => ({ actionId: '', path: p, reason: 'manual_only' })),
      skipped: [],
      method: 'git'
    };
  }
  const safePaths: string[] = [];
  const pathConflicts: RollbackConflict[] = [];
  for (const rel of relPaths) {
    try {
      resolveInside(root, rel);
      safePaths.push(rel);
    } catch {
      pathConflicts.push({ actionId: '', path: rel, reason: 'manual_only' });
    }
  }
  if (pathConflicts.length) {
    return { ok: false, reverted: [], conflicts: pathConflicts, skipped: [], method: 'git' };
  }
  try {
    execFileSync('git', ['checkout', snapshot, '--', ...safePaths], {
      cwd: root,
      windowsHide: true,
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8'
    });
    return { ok: true, reverted: [...safePaths], conflicts: [], skipped: [], method: 'git' };
  } catch (e) {
    const msg = String((e as { stderr?: string; message?: string }).stderr || (e as Error).message || '').toLowerCase();
    const locked = msg.includes('permission') || msg.includes('ebusy') || msg.includes('eperm') || msg.includes('lock') || msg.includes('unlink');
    return {
      ok: false,
      reverted: [],
      conflicts: safePaths.map((p) => ({ actionId: '', path: p, reason: locked ? 'locked' : 'diverged' })),
      skipped: [],
      method: 'git'
    };
  }
}

export function storePreImage(objectsDir: string, filePath: string): { sha?: string; skippedReason?: string; hash: string } {
  if (!existsSync(filePath)) return { hash: '', skippedReason: 'missing' };
  const st = statSync(filePath);
  if (!st.isFile()) return { hash: '', skippedReason: 'missing' };

  const hash = sha256File(filePath);
  if (st.size > MAX_PREIMAGE_BYTES) {
    return { hash, skippedReason: 'arquivo > 5 MB (rollback manual)' };
  }
  const sample = readFirstBytes(filePath, 4096);
  if (isBinaryBuffer(sample)) {
    return { hash, skippedReason: 'arquivo binario (rollback manual)' };
  }

  mkdirSync(objectsDir, { recursive: true });
  const objPath = join(objectsDir, hash);
  if (!existsSync(objPath)) {
    const tmp = `${objPath}.${process.pid}.${Date.now()}.tmp`;
    copyFileSync(filePath, tmp);
    try {
      renameSync(tmp, objPath);
    } catch {
      rmSync(tmp, { force: true });
      if (!existsSync(objPath)) {
        copyFileSync(filePath, objPath);
      }
    }
  }
  return { sha: hash, hash };
}

export interface RollbackItemInput {
  actionId: string;
  relPath: string;
  preImageSha?: string;
  postApplyHash?: string;
  createdPath?: string;
  snapshotSkippedReason?: string;
  expectedContent?: string;
}

const isRetryableFsError = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EBUSY';
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withFsRetries<T>(fn: () => T): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
    try {
      return fn();
    } catch (e) {
      lastErr = e;
      if (!isRetryableFsError(e) || i === RETRY_DELAYS_MS.length) break;
      await sleep(RETRY_DELAYS_MS[i]);
    }
  }
  throw lastErr;
}

function nearestExistingDir(p: string): string {
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return cur;
}

function safeReadTextIfSmall(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    const st = statSync(filePath);
    if (!st.isFile() || st.size > MAX_PREIMAGE_BYTES) return undefined;
    const buf = readFileSync(filePath);
    if (isBinaryBuffer(buf)) return undefined;
    return buf.toString('utf8');
  } catch {
    return undefined;
  }
}

function isForcedLock(forced: Set<string> | undefined, relPath: string, absPath: string): boolean {
  if (!forced || forced.size === 0) return false;
  const relNorm = relPath.replace(/\\/g, '/');
  const absNorm = absPath.replace(/\\/g, '/');
  for (const p of forced) {
    const n = p.replace(/\\/g, '/');
    if (n === relNorm || n === absNorm || n.toLowerCase() === absNorm.toLowerCase()) return true;
  }
  return false;
}

async function checkWritable(absPath: string, forcedLocked: boolean): Promise<void> {
  if (forcedLocked) {
    await withFsRetries(() => {
      const err = new Error('Arquivo bloqueado (teste deterministico).') as NodeJS.ErrnoException;
      err.code = 'EBUSY';
      throw err;
    });
    return;
  }
  await withFsRetries(() => {
    if (existsSync(absPath)) {
      const fd = openSync(absPath, 'r+');
      closeSync(fd);
    } else {
      const dir = nearestExistingDir(dirname(absPath));
      accessSync(dir, constants.W_OK);
    }
  });
}

interface JournalEntry {
  actionId: string;
  relPath: string;
  absPath: string;
  existed: boolean;
  backupFile: string;
  applied: boolean;
}

export async function twoPhaseRollback(opts: {
  workspaceRoot: string;
  objectsDir: string;
  journalFile: string;
  items: RollbackItemInput[];
  forceTestLockPaths?: Set<string>;
}): Promise<RollbackResult> {
  const { workspaceRoot, objectsDir, journalFile, items, forceTestLockPaths } = opts;
  if (!items.length) {
    return { ok: true, reverted: [], conflicts: [], skipped: [], method: 'sha256' };
  }

  // Fase 1: validacao completa antes de tocar qualquer arquivo no disco
  const conflicts: RollbackConflict[] = [];
  const resolved: Array<{ item: RollbackItemInput; abs: string }> = [];

  for (const item of items) {
    let abs: string;
    try {
      abs = resolveInside(workspaceRoot, item.relPath);
    } catch {
      conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'manual_only' });
      continue;
    }

    if (item.snapshotSkippedReason) {
      conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'manual_only' });
      continue;
    }

    if (item.preImageSha) {
      const objPath = join(objectsDir, item.preImageSha);
      if (!existsSync(objPath)) {
        conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'missing' });
        continue;
      }
    } else if (!item.createdPath) {
      conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'missing' });
      continue;
    }

    const exists = existsSync(abs);
    if (exists && item.postApplyHash) {
      let curHash = '';
      try {
        curHash = sha256File(abs);
      } catch {
        conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'locked' });
        continue;
      }
      if (curHash !== item.postApplyHash) {
        const baseContent = item.preImageSha ? safeReadTextIfSmall(join(objectsDir, item.preImageSha)) : undefined;
        const currentContent = safeReadTextIfSmall(abs);
        conflicts.push({
          actionId: item.actionId,
          path: item.relPath,
          reason: 'diverged',
          baseContent,
          expectedContent: item.expectedContent,
          currentContent
        });
        continue;
      }
    }

    try {
      await checkWritable(abs, isForcedLock(forceTestLockPaths, item.relPath, abs));
    } catch {
      conflicts.push({ actionId: item.actionId, path: item.relPath, reason: 'locked' });
      continue;
    }

    resolved.push({ item, abs });
  }

  if (conflicts.length > 0) {
    return { ok: false, reverted: [], conflicts, skipped: [], method: 'sha256' };
  }

  // Fase 2: journal + backup temporario + aplicacao temp/rename com reversao em falha
  const bakDir = `${journalFile}.bakdir`;
  rmSync(bakDir, { recursive: true, force: true });
  mkdirSync(bakDir, { recursive: true });

  const entries: JournalEntry[] = resolved.map(({ item, abs }, idx) => {
    const existed = existsSync(abs);
    const backupFile = join(bakDir, `${idx}.bak`);
    if (existed) {
      copyFileSync(abs, backupFile);
    }
    return {
      actionId: item.actionId,
      relPath: item.relPath,
      absPath: abs,
      existed,
      backupFile,
      applied: false
    };
  });

  writeJsonAtomic(journalFile, { startedAt: new Date().toISOString(), entries });

  const revertedIds = new Set<string>();
  const createdTemps: string[] = [];

  try {
    for (let i = 0; i < resolved.length; i++) {
      const { item, abs } = resolved[i];
      const entry = entries[i];

      if (item.createdPath && !item.preImageSha) {
        if (existsSync(abs)) {
          await withFsRetries(() => unlinkSync(abs));
        }
      } else if (item.preImageSha) {
        const objPath = join(objectsDir, item.preImageSha);
        mkdirSync(dirname(abs), { recursive: true });
        const tmp = `${abs}.${process.pid}.${Date.now()}.${i}.tmp`;
        createdTemps.push(tmp);
        copyFileSync(objPath, tmp);
        await withFsRetries(() => renameSync(tmp, abs));
      }

      entry.applied = true;
      revertedIds.add(item.actionId);
    }

    rmSync(journalFile, { force: true });
    rmSync(bakDir, { recursive: true, force: true });
    return { ok: true, reverted: Array.from(revertedIds), conflicts: [], skipped: [], method: 'sha256' };
  } catch (err) {
    // Reverte todos os itens ja alterados usando os backups em .bakdir
    for (const tmp of createdTemps) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // ignora erro ao limpar tmp
      }
    }

    const failedItem = entries.find((e) => !e.applied) ?? entries[entries.length - 1];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e.applied) continue;
      try {
        if (e.existed && existsSync(e.backupFile)) {
          mkdirSync(dirname(e.absPath), { recursive: true });
          const tmp = `${e.absPath}.restore.${process.pid}.${i}.tmp`;
          copyFileSync(e.backupFile, tmp);
          renameSync(tmp, e.absPath);
        } else if (!e.existed && existsSync(e.absPath)) {
          unlinkSync(e.absPath);
        }
      } catch {
        // melhor esforco na reversao
      }
    }

    rmSync(journalFile, { force: true });
    rmSync(bakDir, { recursive: true, force: true });

    const reason: RollbackConflict['reason'] = isRetryableFsError(err) ? 'locked' : 'diverged';
    return {
      ok: false,
      reverted: [],
      conflicts: failedItem ? [{ actionId: failedItem.actionId, path: failedItem.relPath, reason }] : [],
      skipped: [],
      method: 'sha256'
    };
  }
}

export function gcPreImages(
  objectsDir: string,
  referencedShas: Set<string>,
  opts?: { maxAgeDays?: number; maxBytes?: number; nowMs?: number }
): { removed: number; freedBytes: number } {
  if (!existsSync(objectsDir)) return { removed: 0, freedBytes: 0 };

  const maxAgeDays = opts?.maxAgeDays ?? 30;
  const maxBytes = opts?.maxBytes ?? 200 * 1024 * 1024;
  const nowMs = opts?.nowMs ?? Date.now();
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;

  interface ObjInfo {
    name: string;
    path: string;
    size: number;
    mtimeMs: number;
    referenced: boolean;
  }

  const all: ObjInfo[] = [];
  for (const name of readdirSync(objectsDir)) {
    const full = join(objectsDir, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      all.push({
        name,
        path: full,
        size: st.size,
        mtimeMs: st.mtimeMs,
        referenced: referencedShas.has(name)
      });
    } catch {
      // ignora arquivo inacessivel
    }
  }

  let removed = 0;
  let freedBytes = 0;
  const kept: ObjInfo[] = [];

  for (const obj of all) {
    if (!obj.referenced && nowMs - obj.mtimeMs > maxAgeMs) {
      try {
        unlinkSync(obj.path);
        removed++;
        freedBytes += obj.size;
        continue;
      } catch {
        // se falhou remover, mantem na conta
      }
    }
    kept.push(obj);
  }

  let totalBytes = kept.reduce((sum, o) => sum + o.size, 0);
  if (totalBytes > maxBytes) {
    const unrefOldestFirst = kept.filter((o) => !o.referenced).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const obj of unrefOldestFirst) {
      if (totalBytes <= maxBytes) break;
      try {
        unlinkSync(obj.path);
        removed++;
        freedBytes += obj.size;
        totalBytes -= obj.size;
      } catch {
        // ignora
      }
    }
  }

  return { removed, freedBytes };
}
