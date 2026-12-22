import type { EstruturaDebate, EstruturaR1, EstruturaRevisao, ParticipantConfig, ProviderId, Turn } from '../../shared/types';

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

function truncDigest(text: string, max: number): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max) + '...[cortado]';
}

/**
 * Gera um digest compacto dos turnos para economizar tokens nas camadas de debate/revisao.
 * Ignora turnos invalidos (status !== 'ok' ou excludedFromContext === true).
 */
export function buildParticipantDigest(
  turns: Turn[],
  opts?: { maxArgChars?: number; maxPropChars?: number }
): string {
  const maxArgChars = opts?.maxArgChars ?? 300;
  const maxPropChars = opts?.maxPropChars ?? 800;
  const lines: string[] = [];

  for (const t of turns) {
    if (t.status !== 'ok' || t.excludedFromContext === true) continue;
    const roleTag = t.kind === 'advogado' ? `${t.role} - Advogado do Diabo` : t.role;
    const parts: string[] = [`[${t.label} | ${roleTag}]`];

    if (t.structured && 'proposta' in t.structured) {
      const r1 = t.structured as EstruturaR1;
      if (r1.proposta?.trim()) parts.push(`Proposta: ${truncDigest(r1.proposta, maxPropChars)}`);
      if (r1.argumentos?.length) {
        parts.push('Argumentos:');
        for (const a of r1.argumentos) {
          parts.push(`- [${a.id}] (${a.tipo}) ${truncDigest(a.texto, maxArgChars)}`);
        }
      }
      if (r1.riscos?.length) {
        parts.push(`Riscos: ${r1.riscos.map((r) => truncDigest(r, maxArgChars)).join(' | ')}`);
      }
    } else if (t.structured && 'interacoes' in t.structured) {
      const deb = t.structured as EstruturaDebate;
      if (deb.interacoes?.length) {
        parts.push('Interacoes:');
        for (const it of deb.interacoes) {
          const alvo = it.alvo_argumento_id ? `${it.alvo_argumento_id} ` : '';
          parts.push(`- -> ${alvo}(${it.tipo}) ${truncDigest(it.texto, maxArgChars)}`);
        }
      }
      if (deb.novos_riscos?.length) {
        parts.push(`Riscos: ${deb.novos_riscos.map((r) => truncDigest(r, maxArgChars)).join(' | ')}`);
      }
    } else if (t.structured && 'posicao_final' in t.structured) {
      const rev = t.structured as EstruturaRevisao;
      if (rev.posicao_final?.trim()) parts.push(`Posicao final: ${truncDigest(rev.posicao_final, maxPropChars)}`);
      if (rev.justificativa?.trim()) parts.push(`Justificativa: ${truncDigest(rev.justificativa, maxArgChars)}`);
      if (rev.divergencias_remanescentes?.length) {
        parts.push(`Divergencias: ${rev.divergencias_remanescentes.map((d) => truncDigest(d, maxArgChars)).join(' | ')}`);
      }
    } else if (t.raw?.trim()) {
      parts.push(truncDigest(t.raw, maxPropChars));
    }

    lines.push(parts.join('\n'));
  }

  return lines.join('\n\n');
}
