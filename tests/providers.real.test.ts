import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderService } from '../src/core/providers/service';
import { DEFAULT_LIMITS } from '../src/shared/types';

// Integração com CLIs reais (consome cota). Rode com MESA_REAL=1 npx vitest run tests/providers.real.test.ts
const REAL = process.env.MESA_REAL === '1';
const root = mkdtempSync(join(tmpdir(), 'mesa-real-'));
const svc = new ProviderService({
  cliDir: join(root, 'clis'), sessionRuntimeDir: join(root, 'sess'), sandboxRoot: join(root, 'sb'),
  nodeExec: process.execPath, nodeIsElectron: false,
  getPrefs: () => ({ model: '', effort: '', sessionMode: 'sistema', allowPathFallback: true, models: [] })
});
void DEFAULT_LIMITS;
const schema = { type: 'object', properties: { resposta: { type: 'string' } }, required: ['resposta'], additionalProperties: false };

describe.skipIf(!REAL)('CLIs reais', () => {
  for (const id of ['claude', 'codex', 'gemini'] as const) {
    it(`${id}: status + invoke estruturado`, async () => {
      const info = await svc.info(id);
      console.log(id, info.state, info.version, info.account, info.cliPath);
      expect(info.state).toBe('conectado');
      const r = await svc.invoke(id, { prompt: 'Preencha o campo resposta com a palavra ok.', model: id === 'claude' ? 'haiku' : id === 'gemini' ? 'gemini-4-carbon' : '', effort: id === 'gemini' ? 'low' : '', images: [], schema, timeoutMs: 120000 });
      console.log(id, r);
      expect(r.ok).toBe(true);
      expect(JSON.parse(r.text).resposta.toLowerCase()).toContain('ok');
    }, 150000);
  }
  it('claude: imagem via stream-json', async () => {
    const { writeFileSync } = await import('node:fs');
    // PNG 1x1 vermelho
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const p = join(root, 'x.png');
    writeFileSync(p, png);
    const r = await svc.invoke('claude', { prompt: 'Há uma imagem anexa? Responda apenas SIM ou NAO.', model: 'haiku', effort: '', images: [{ path: p, mime: 'image/png' }], timeoutMs: 120000 });
    console.log('img', r);
    expect(r.ok).toBe(true);
  }, 150000);
});
