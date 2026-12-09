import type { MesaApi, Result } from './types';
import { toast } from './toast';

export function hasMesa(): boolean {
  return typeof window !== 'undefined' && typeof window.mesa !== 'undefined';
}
export function api(): MesaApi { return window.mesa; }
export function errMsg(e: unknown): string { return e instanceof Error ? e.message : String(e); }

/** Executa uma chamada que devolve Result; erros viram toast. */
export async function run<T = void>(p: Promise<Result<T>>, okMessage?: string): Promise<Result<T>> {
  try {
    const r = await p;
    if (!r.ok) toast.error(r.error ?? 'A operação falhou.');
    else if (okMessage) toast.ok(okMessage);
    return r;
  } catch (e) {
    toast.error(errMsg(e));
    return { ok: false, error: errMsg(e) };
  }
}

/** Executa uma chamada que pode lançar; erros viram toast e devolve o fallback. */
export async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try { return await p; } catch (e) { toast.error(errMsg(e)); return fallback; }
}
