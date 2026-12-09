import { diffLines } from 'diff';
import type { DiffLine } from '../../shared/types';

/** Diff linha a linha; colapsa trechos longos sem mudança mantendo 3 linhas de contexto. */
export function makeDiff(before: string, after: string, context = 3): DiffLine[] {
  const parts = diffLines(before, after);
  const raw: DiffLine[] = [];
  for (const p of parts) {
    const op: DiffLine['op'] = p.added ? '+' : p.removed ? '-' : ' ';
    const lines = p.value.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (const l of lines) raw.push({ op, text: l });
  }
  const keep = new Array(raw.length).fill(false);
  raw.forEach((l, i) => {
    if (l.op !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(raw.length - 1, i + context); k++) keep[k] = true;
  });
  const out: DiffLine[] = [];
  let skipped = 0;
  raw.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ op: ' ', text: `… ${skipped} linhas sem alteração …` });
      skipped = 0;
      out.push(l);
    } else skipped++;
  });
  if (skipped && out.length) out.push({ op: ' ', text: `… ${skipped} linhas sem alteração …` });
  return out;
}

export const countChanges = (d: DiffLine[]) => ({ added: d.filter((x) => x.op === '+').length, removed: d.filter((x) => x.op === '-').length });
