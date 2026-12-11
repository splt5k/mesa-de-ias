import { describe, expect, it } from 'vitest';
import { highlight } from '../src/renderer/src/lib/highlight';

describe('highlight', () => {
  it('tokeniza linguagens com comentario #, -- e // sem lançar SyntaxError', () => {
    for (const [lang, sample] of [
      ['ts', 'const x = `ola ${1}`;\n// comentario\n/* bloco */\nreturn 42;'],
      ['py', '# comentario\ndef soma(a, b):\n  return "ok"'],
      ['sql', '-- consulta\nSELECT * FROM vendas WHERE id = 10;'],
      ['bash', '#!/bin/bash\necho "oi"'],
      ['json', '{"ok": true, "n": 123}'],
      ['', 'texto puro 123']
    ] as const) {
      const tokens = highlight(sample, lang);
      expect(tokens.map((t) => t.text).join('')).toBe(sample);
    }
  });
});
