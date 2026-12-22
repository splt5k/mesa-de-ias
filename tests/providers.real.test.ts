import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderService } from '../src/core/providers/service';
import {
  claudeAdapter,
  codexAdapter,
  geminiAdapter,
  parseClaudeStreamLine,
  parseCodexStreamLine,
  parseGeminiStreamLine
} from '../src/core/providers/adapters';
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

describe('flags somente leitura no Modo Rapido e parsers de stream (PRD)', () => {
  const ws = join(root, 'readonly-ws');
  const ctx = { sessionDir: join(root, 'sess'), sandboxDir: join(root, 'sb'), cli: null };

  it('Claude usa --allowedTools Read,Grep,Glob e --output-format stream-json sem schema/imagens', () => {
    const inv = claudeAdapter.buildInvocation(ctx, {
      prompt: 'oi',
      model: 'sonnet',
      effort: 'low',
      images: [],
      timeoutMs: 1000,
      readOnlyWorkspace: ws
    });
    const allowedIdx = inv.args.indexOf('--allowedTools');
    expect(allowedIdx).toBeGreaterThanOrEqual(0);
    expect(inv.args[allowedIdx + 1]).toBe('Read,Grep,Glob');
    expect(inv.args).not.toContain('--tools');
    const outIdx = inv.args.indexOf('--output-format');
    expect(outIdx).toBeGreaterThanOrEqual(0);
    expect(inv.args[outIdx + 1]).toBe('stream-json');
    expect(inv.args).not.toContain('--json-schema');
  });

  it('Codex usa -s read-only e -C <workspace>', () => {
    const inv = codexAdapter.buildInvocation(ctx, {
      prompt: 'oi',
      model: '',
      effort: 'low',
      images: [],
      timeoutMs: 1000,
      readOnlyWorkspace: ws
    });
    const sIdx = inv.args.indexOf('-s');
    expect(sIdx).toBeGreaterThanOrEqual(0);
    expect(inv.args[sIdx + 1]).toBe('read-only');
    const cIdx = inv.args.indexOf('-C');
    expect(cIdx).toBeGreaterThanOrEqual(0);
    expect(inv.args[cIdx + 1]).toBe(ws);
  });

  it('Gemini usa --mode plan e --sandbox sem --auto-edit ou --yolo', () => {
    const inv = geminiAdapter.buildInvocation(ctx, {
      prompt: 'oi',
      model: 'gemini-4-neon',
      effort: 'low',
      images: [],
      timeoutMs: 1000,
      readOnlyWorkspace: ws
    });
    const mIdx = inv.args.indexOf('--mode');
    expect(mIdx).toBeGreaterThanOrEqual(0);
    expect(inv.args[mIdx + 1]).toBe('plan');
    expect(inv.args).toContain('--sandbox');
    expect(inv.args).not.toContain('--auto-edit');
    expect(inv.args).not.toContain('--yolo');
  });

  it('contrato de parseClaudeStreamLine: text_delta, tool, usage (cacheReadTokens, estimated: false) e done', () => {
    expect(parseClaudeStreamLine(JSON.stringify({ type: 'stream_event', event: { delta: { text: 'ola ' } } }))).toEqual([
      { type: 'text_delta', text: 'ola ' }
    ]);
    expect(parseClaudeStreamLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } }))).toEqual([
      { type: 'tool', name: 'Read', status: 'running' }
    ]);
    const done = parseClaudeStreamLine(JSON.stringify({
      type: 'result',
      result: 'resposta final',
      total_cost_usd: 0.012,
      usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 25 }
    }));
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      type: 'done',
      text: 'resposta final',
      usage: {
        inputTokens: 150,
        outputTokens: 25,
        totalTokens: 175,
        cacheReadTokens: 40,
        cacheCreationTokens: 10,
        costUsd: 0.012,
        estimated: false
      }
    });
  });

  it('contrato de parseCodexStreamLine: text_delta, tool, usage (cacheReadTokens, estimated: false) e done', () => {
    expect(parseCodexStreamLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'chunk' } }))).toEqual([
      { type: 'text_delta', text: 'chunk' }
    ]);
    expect(parseCodexStreamLine(JSON.stringify({ type: 'item.updated', item: { type: 'command_execution', command: 'rg foo', status: 'running' } }))).toEqual([
      { type: 'tool', name: 'rg foo', status: 'running' }
    ]);
    const done = parseCodexStreamLine(JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 200, cached_input_tokens: 80, output_tokens: 50 }
    }));
    expect(done).toEqual([
      {
        type: 'done',
        usage: {
          inputTokens: 200,
          outputTokens: 50,
          totalTokens: 250,
          cacheReadTokens: 80,
          estimated: false
        }
      }
    ]);
  });

  it('contrato de parseGeminiStreamLine: text_delta, tool, usage (cacheReadTokens, estimated: false) e done', () => {
    expect(parseGeminiStreamLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'parcial' } }))).toEqual([
      { type: 'text_delta', text: 'parcial' }
    ]);
    expect(parseGeminiStreamLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'read_file', tool_name: 'read_file', status: 'running' } }))).toEqual([
      { type: 'tool', name: 'read_file', status: 'running' }
    ]);
    const done = parseGeminiStreamLine(JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response: 'concluido\n',
        usage: { input_tokens: 300, cached_tokens: 60, output_tokens: 45, total_tokens: 345 }
      }
    }));
    expect(done).toEqual([
      {
        type: 'done',
        text: 'concluido',
        usage: {
          inputTokens: 300,
          outputTokens: 45,
          totalTokens: 345,
          cacheReadTokens: 60,
          estimated: false
        }
      }
    ]);
  });
});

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
