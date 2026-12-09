import type { ParticipantConfig, ProviderId } from '../../shared/types';

/** PRNG determinístico (mulberry32) a partir de uma string. */
function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const labelFor = (i: number) => `Participante ${String.fromCharCode(65 + i)}`;
export const letterOf = (label: string) => label.replace(/^Participante\s+/i, '').trim().charAt(0).toUpperCase();

/** Atribui rótulos neutros embaralhados (estáveis por reunião). */
export function assignLabels(meetingId: string, providers: ProviderId[]): Record<ProviderId, string> {
  const rnd = seeded(meetingId);
  const idx = providers.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const out = {} as Record<ProviderId, string>;
  providers.forEach((p, i) => (out[p] = labelFor(idx[i])));
  return out;
}

export function activeSorted(parts: ParticipantConfig[]): ParticipantConfig[] {
  return parts.filter((p) => p.enabled).sort((a, b) => a.label.localeCompare(b.label));
}

/** Verifica que um texto destinado às IAs não vaza marca/modelo dos participantes. */
export function leaksIdentity(text: string): string[] {
  const hits: string[] = [];
  for (const w of ['Claude', 'Anthropic', 'OpenAI', 'ChatGPT', 'Codex', 'GPT', 'Gemini', 'Google', 'Opus', 'Sonnet', 'Haiku']) {
    if (new RegExp(`\\b${w}\\b`, 'i').test(text)) hits.push(w);
  }
  return hits;
}
