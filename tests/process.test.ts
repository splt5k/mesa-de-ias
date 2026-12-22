import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runProcess, liveChildCount } from '../src/core/providers/runner';
import { runWithAbort } from '../src/core/resources/webActions';
import { resolveCli, targetFromCmdShim } from '../src/core/providers/resolve';
import { claudeAdapter, codexAdapter, geminiAdapter, geminiModelArgs, parseAgyModels, readClaudeCatalogModels, readCodexCachedModels } from '../src/core/providers/adapters';
import { ProviderService } from '../src/core/providers/service';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'mesa-p-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const alive = (pid: number) => { const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }); return r.stdout.includes(String(pid)); };

describe('execução de processos', () => {
  it('prompt por stdin, captura stdout/stderr em tempo real', async () => {
    const chunks: string[] = [];
    const r = await runProcess({ command: process.execPath, args: ['-e', "process.stdin.on('data',d=>{process.stderr.write('E');process.stdout.write(String(d).toUpperCase())})"], stdin: 'olá', onData: (s, t) => chunks.push(s + ':' + t) });
    expect(r.stdout).toBe('OLÁ');
    expect(r.exitCode).toBe(0);
    expect(chunks.some((c) => c.startsWith('stdout:'))).toBe(true);
    expect(chunks.some((c) => c.startsWith('stderr:'))).toBe(true);
  });
  it('timeout e cancelamento encerram a ÁRVORE de processos (sem órfãos)', async () => {
    const d = tmp();
    const grand = "setInterval(()=>{},1000)";
    writeFileSync(join(d, 'parent.js'), `const {spawn}=require('child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore'});console.log('GRAND='+c.pid);setInterval(()=>{},1000)`);
    let out = '';
    const ac = new AbortController();
    const p = runProcess({ command: process.execPath, args: [join(d, 'parent.js')], signal: ac.signal, onData: (_s, t) => { out += t; } });
    await new Promise((r) => setTimeout(r, 800));
    const gpid = Number(out.match(/GRAND=(\d+)/)![1]);
    expect(alive(gpid)).toBe(true);
    ac.abort();
    const r = await p;
    expect(r.cancelled).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(alive(gpid)).toBe(false);
    expect(liveChildCount()).toBe(0);
    const t = await runProcess({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 300 });
    expect(t.timedOut).toBe(true);
    expect(liveChildCount()).toBe(0);
  });
  it('erro de spawn não derruba', async () => {
    const r = await runProcess({ command: 'nao-existe-xyz', args: [] });
    expect(r.spawnError || r.exitCode !== 0).toBeTruthy();
  });
  it('descarta chunks tardios apos isValidExecution() === false ou abort', async () => {
    let valid = true;
    const seen: string[] = [];
    const r = await runProcess({
      command: process.execPath,
      args: ['-e', "process.stdout.write('ANTES'); setTimeout(() => { process.stdout.write('DEPOIS'); process.stderr.write('ERR_TARDIO'); }, 150);"],
      isValidExecution: () => valid,
      onData: (s, t) => {
        seen.push(s + ':' + t);
        if (t.includes('ANTES')) valid = false;
      }
    });
    expect(r.stdout).toContain('ANTES');
    expect(r.stdout).not.toContain('DEPOIS');
    expect(r.stderr).not.toContain('ERR_TARDIO');
    expect(seen.some((c) => c.includes('DEPOIS'))).toBe(false);
    expect(seen.some((c) => c.includes('ERR_TARDIO'))).toBe(false);

    const seenBlocked: string[] = [];
    const blocked = await runProcess({
      command: process.execPath,
      args: ['-e', "process.stdout.write('NUNCA'); process.stderr.write('ERR_NUNCA');"],
      isValidExecution: () => false,
      onData: (s, t) => seenBlocked.push(s + ':' + t)
    });
    expect(blocked.stdout).toBe('');
    expect(blocked.stderr).toBe('');
    expect(seenBlocked).toEqual([]);

    const ac = new AbortController();
    const seenAbort: string[] = [];
    let aborted = false;
    const rAbort = await runProcess({
      command: process.execPath,
      args: ['-e', "process.stdout.write('INICIO'); setInterval(() => process.stdout.write('TARDIO'), 20);"],
      signal: ac.signal,
      onData: (s, t) => {
        if (aborted) seenAbort.push(s + ':' + t);
        if (t.includes('INICIO') && !aborted) {
          aborted = true;
          ac.abort();
        }
      }
    });
    expect(rAbort.cancelled).toBe(true);
    expect(seenAbort).toEqual([]);
    expect(rAbort.stdout).not.toContain('TARDIO');
    expect(liveChildCount()).toBe(0);
  });
  it('encerramento local no Windows (taskkill /T /F) termina em <= 2 s sem orfaos', async () => {
    const d = tmp();
    const grand = 'setInterval(()=>{},1000)';
    writeFileSync(join(d, 'parent-fast.js'), `const {spawn}=require('child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore'});console.log('GRAND='+c.pid);setInterval(()=>{},1000)`);
    let out = '';
    const ac = new AbortController();
    const p = runProcess({ command: process.execPath, args: [join(d, 'parent-fast.js')], signal: ac.signal, onData: (_s, t) => { out += t; } });
    await new Promise((r) => setTimeout(r, 500));
    const match = out.match(/GRAND=(\d+)/);
    expect(match).not.toBeNull();
    const gpid = Number(match![1]);
    expect(alive(gpid)).toBe(true);
    const start = Date.now();
    ac.abort();
    const r = await p;
    const elapsedMs = Date.now() - start;
    expect(r.cancelled).toBe(true);
    expect(elapsedMs).toBeLessThanOrEqual(2000);
    expect(alive(gpid)).toBe(false);
    expect(liveChildCount()).toBe(0);
  });
});

describe('runWithAbort (acoes web)', () => {
  it('cancela via AbortSignal e descarta resultado tardio', async () => {
    const ac = new AbortController();
    let lateResolved = false;
    let settledValue: string | undefined;
    const p = runWithAbort(
      () => new Promise<string>((resolve) => setTimeout(() => { lateResolved = true; resolve('tardio'); }, 150)),
      { signal: ac.signal, timeoutMs: 5000 }
    ).then((v) => { settledValue = v; return v; });
    setTimeout(() => ac.abort(), 20);
    await expect(p).rejects.toThrow(/cancelada/i);
    await new Promise((r) => setTimeout(r, 200));
    expect(lateResolved).toBe(true);
    expect(settledValue).toBeUndefined();
  });
  it('rejeita imediatamente quando signal ja esta abortado e aplica timeout', async () => {
    const ac = new AbortController();
    ac.abort();
    let called = false;
    await expect(runWithAbort(async () => { called = true; return 'ok'; }, { signal: ac.signal })).rejects.toThrow(/cancelada/i);
    expect(called).toBe(false);

    let lateResolved = false;
    const pTimeout = runWithAbort(
      () => new Promise<string>((resolve) => setTimeout(() => { lateResolved = true; resolve('depois'); }, 150)),
      { timeoutMs: 30 }
    );
    await expect(pTimeout).rejects.toThrow(/excedeu/i);
    await new Promise((r) => setTimeout(r, 180));
    expect(lateResolved).toBe(true);
  });
});

describe('resolução de CLIs e adaptadores', () => {
  it('prefere runtime/clis; roda scripts JS via runtime Node/Electron; fallback PATH respeita a permissão', () => {
    const cli = tmp();
    mkdirSync(join(cli, 'gemini'), { recursive: true });
    writeFileSync(join(cli, 'gemini', 'index.js'), 'console.log(1)');
    const r = resolveCli(geminiAdapter, { cliDir: cli, allowPath: false, nodeExec: 'ELECTRON', nodeIsElectron: true });
    expect(r!.source).toBe('runtime');
    expect(r!.command).toBe('ELECTRON');
    expect(r!.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(resolveCli(claudeAdapter, { cliDir: cli, allowPath: false, nodeExec: 'n', nodeIsElectron: false })).toBeNull();
    mkdirSync(join(cli, 'codex'), { recursive: true });
    writeFileSync(join(cli, 'codex', 'codex.exe'), '');
    expect(resolveCli(codexAdapter, { cliDir: cli, allowPath: false, nodeExec: 'n', nodeIsElectron: false })!.displayPath).toContain('codex.exe');
    const fake = tmp();
    writeFileSync(join(fake, 'claude.exe'), '');
    expect(resolveCli(claudeAdapter, { cliDir: cli, allowPath: true, nodeExec: 'n', nodeIsElectron: false, whereFn: () => [join(fake, 'claude.exe')] })!.source).toBe('path');
  });
  it('resolve shim .cmd do npm para o executável real', () => {
    const d = tmp();
    mkdirSync(join(d, 'node_modules', 'p', 'bin'), { recursive: true });
    writeFileSync(join(d, 'node_modules', 'p', 'bin', 'c.exe'), '');
    writeFileSync(join(d, 'c.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\p\\bin\\c.exe"   %*\r\n');
    expect(targetFromCmdShim(join(d, 'c.cmd'))).toBe(join(d, 'node_modules', 'p', 'bin', 'c.exe'));
  });
  it('flags de segurança: Claude sem ferramentas, Codex read-only, sessão isolada por variável', () => {
    const ctx = { sessionDir: 'S:\\sess\\claude', sandboxDir: tmp(), cli: null };
    const c = claudeAdapter.buildInvocation(ctx, { prompt: 'p', model: 'sonnet', effort: 'high', images: [], schema: { a: 1 }, timeoutMs: 1 });
    expect(c.args).toEqual(expect.arrayContaining(['-p', '--tools', '', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--model', 'sonnet', '--effort', 'high', '--json-schema']));
    expect(c.args[c.args.indexOf('--tools') + 1]).toBe('');
    expect(c.env.CLAUDE_CONFIG_DIR).toBe('S:\\sess\\claude');
    expect(c.stdin).toBe('p');
    const x = codexAdapter.buildInvocation({ ...ctx, sessionDir: 'S:\\sess\\codex' }, { prompt: 'p', model: '', effort: 'low', images: [{ path: 'i.png', mime: 'image/png' }], schema: { a: 1 }, timeoutMs: 1 });
    expect(x.args).toEqual(expect.arrayContaining(['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec', '--output-schema', '-i', 'i.png']));
    expect(x.args).not.toContain('-m');
    expect(x.args.at(-1)).toBe('-');
    expect(x.env.CODEX_HOME).toBe('S:\\sess\\codex');
    const g = geminiAdapter.buildInvocation({ ...ctx, sessionDir: 'S:\g' }, { prompt: 'olá', model: 'gemini-4-carbon', effort: 'xhigh', images: [], schema: { a: 1 }, timeoutMs: 1 });
    expect(g.env).toMatchObject({ USERPROFILE: 'S:\g', HOME: 'S:\g', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' });
    expect(g.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--mode', 'plan', '--sandbox', '--json-schema', '-p=']));
    expect(g.args[g.args.indexOf('--model') + 1]).toBe('gemini-4-carbon-high'); // Carbon não tem xhigh
    expect(g.args).not.toContain('--effort');
    expect(JSON.parse(g.stdin!)).toEqual({ event: 'user', message: { content: 'olá' } });
    expect(geminiModelArgs('gemini-4-hydrogen', 'max')).toEqual(['--model', 'gemini-4-hydrogen-xhigh']);
    expect(geminiModelArgs('gemini-4-neon', '')).toEqual(['--model', 'gemini-4-neon-medium']);
    expect(geminiModelArgs('gemini-4-neon-low', 'high')).toEqual(['--model', 'gemini-4-neon-low']);
    expect(geminiModelArgs('gemini-helium', 'xhigh')).toEqual(['--model', 'gemini-helium-xhigh']);
    expect(parseAgyModels('Fetching available models...\ngemini-helium-high\tGemini Helium (High)\ngemini-helium-low\tGemini Helium (Low)\ngemini-pro-orchestrator\tOrchestrator\n')).toEqual(['gemini-helium', 'gemini-pro-orchestrator']);
    expect(geminiModelArgs('gemini-pro-orchestrator', 'high')).toEqual(['--model', 'gemini-pro-orchestrator']);
    expect(geminiModelArgs('', 'high')).toEqual(['--effort', 'high']);
    const clDir = tmp();
    mkdirSync(join(clDir, 'cache', 'model-catalog'), { recursive: true });
    writeFileSync(join(clDir, 'cache', 'model-catalog', 'cat.json'), JSON.stringify({ fetchedAt: 100, catalog: { config: { models: [{ id: 'claude-opus-5-6' }, { id: 'claude-fable-5-2' }] } } }));
    expect(readClaudeCatalogModels(clDir)).toEqual(['sonnet', 'opus', 'haiku', 'fable', 'claude-opus-5-6', 'claude-fable-5-2']);
    const cxDir = tmp();
    writeFileSync(join(cxDir, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-reserve', visibility: 'hide' }, { slug: 'gpt-6-luna', visibility: 'list' }, { slug: 'gpt-5.6-luna', visibility: 'list' }] }));
    expect(readCodexCachedModels(cxDir)).toEqual(['gpt-6-luna', 'gpt-5.6-luna']);
    expect(claudeAdapter.buildInvocation({ ...ctx, sessionDir: '' }, { prompt: 'p', model: '', effort: '', images: [], timeoutMs: 1 }).env).toEqual({});
    expect(geminiAdapter.buildInvocation({ ...ctx, sessionDir: '' }, { prompt: 'p', model: '', effort: '', images: [], timeoutMs: 1 }).env).toEqual({});
  });
  it('parsers de saída das CLIs', () => {
    const ctx = { sessionDir: '', sandboxDir: tmp(), cli: null };
    const cl = claudeAdapter.buildInvocation(ctx, { prompt: '', model: '', effort: '', images: [], timeoutMs: 1 });
    expect(cl.parse(JSON.stringify({ type: 'result', result: 'texto', structured_output: { a: 1 } }), '').text).toBe('{"a":1}');
    expect(cl.parse(JSON.stringify({ type: 'result', is_error: true, result: 'falhou' }), '').error).toBe('falhou');
    const cx = codexAdapter.buildInvocation(ctx, { prompt: '', model: '', effort: '', images: [], timeoutMs: 1 });
    const jl = [{ type: 'thread.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'resp' } }].map((o) => JSON.stringify(o)).join('\n');
    expect(cx.parse(jl, '').text).toBe('resp');
    expect(cx.parse(JSON.stringify({ type: 'turn.failed', error: { message: 'modelo não suportado' } }), '').error).toBe('modelo não suportado');
    const ge = geminiAdapter.buildInvocation(ctx, { prompt: '', model: '', effort: '', images: [], timeoutMs: 1 });
    const ev = (o: unknown) => JSON.stringify(o);
    expect(ge.parse([ev({ event: 'init' }), ev({ event: 'result', result: { status: 'SUCCESS', response: 'oi\n' } })].join('\n'), '').text).toBe('oi');
    expect(ge.parse(ev({ event: 'result', result: { status: 'SUCCESS', response: '{"a":1}\n', structured_output: { a: 1 } } }), '').text).toBe('{"a":1}');
    expect(ge.parse(ev({ event: 'result', result: { status: 'ERROR', error: 'cota esgotada' } }), '').error).toBe('cota esgotada');
    expect(ge.parse(ev({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'read_file' }] } }), '').error).toMatch(/ferramenta/);
    expect(ge.parse('lixo', '').error).toMatch(/sem evento/);
  });
  it('ProviderService com CLI falsa: estado, invocação, erro de processo, timeout e CLI ausente', async () => {
    const root = tmp();
    const cliDir = join(root, 'clis');
    mkdirSync(join(cliDir, 'gemini'), { recursive: true });
    // "agy" falso em Node: --version, usage (autenticação) e resposta stream-json ecoando o prompt
    writeFileSync(join(cliDir, 'gemini', 'index.js'), `
      const a = process.argv.slice(2);
      if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
      if (a[0] === 'usage') { console.error('Error: Please sign in to view account usage.'); process.exit(1); }
      let s=''; process.stdin.on('data',d=>s+=d); process.stdin.on('end',()=>{
        const p = JSON.parse(s.trim()).message.content;
        const out = (r) => console.log(JSON.stringify({event:'result',result:r}));
        if (p.includes('FALHAR')) { out({status:'ERROR',error:'429 rate limit'}); process.exit(1); }
        if (p.includes('DORMIR')) { setInterval(()=>{},1000); return; }
        out({status:'SUCCESS',response:'eco:'+p+'\\n'});
      });`);
    const svc = new ProviderService({ cliDir, sessionRuntimeDir: join(root, 'sess'), sandboxRoot: join(root, 'sb'), nodeExec: process.execPath, nodeIsElectron: false, getPrefs: () => ({ model: '', effort: '', sessionMode: 'isolada', allowPathFallback: false, models: [] }) });
    const info = await svc.info('gemini');
    expect(info.version).toBe('9.9.9');
    expect(info.state).toBe('desconectado');
    expect(info.cliSource).toBe('runtime');
    expect((await svc.info('claude')).state).toBe('nao_instalada');
    const r = await svc.invoke('gemini', { prompt: 'olá', model: '', effort: '', images: [], timeoutMs: 20000 });
    expect(r).toMatchObject({ ok: true, text: 'eco:olá' });
    const bad = await svc.invoke('gemini', { prompt: 'FALHAR', model: '', effort: '', images: [], timeoutMs: 20000 });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/rate limit/);
    const to = await svc.invoke('gemini', { prompt: 'DORMIR', model: '', effort: '', images: [], timeoutMs: 500 });
    expect(to.timedOut).toBe(true);
    expect(liveChildCount()).toBe(0);
    expect((await svc.invoke('claude', { prompt: 'x', model: '', effort: '', images: [], timeoutMs: 1000 })).error).toMatch(/não instalada/);
  });
});
