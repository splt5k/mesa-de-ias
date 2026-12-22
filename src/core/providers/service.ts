import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProviderId, ProviderInfo, ProviderPrefs } from '../../shared/types';
import { ADAPTERS } from './adapters';
import { resolveCli, type ResolveOptions } from './resolve';
import { runProcess } from './runner';
import type { InvokeRequest, InvokeResult, ProviderAdapter, ProviderEnvCtx } from './types';

export interface ProviderServiceDeps {
  cliDir: string;
  sessionRuntimeDir: string;
  sandboxRoot: string;
  nodeExec: string;
  nodeIsElectron: boolean;
  getPrefs(id: ProviderId): ProviderPrefs;
  whereFn?: (name: string) => string[];
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Remove a pasta de trabalho temporária; processos filhos (ex.: daemon do agy) podem segurá-la por instantes, então tenta de novo e nunca lança. */
function cleanSandbox(dir: string): void {
  for (let i = 0; i < 6; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

export class ProviderService {
  constructor(private d: ProviderServiceDeps) {}

  adapter(id: ProviderId): ProviderAdapter {
    return ADAPTERS[id];
  }

  private resolveOpts(id: ProviderId): ResolveOptions {
    return { cliDir: this.d.cliDir, allowPath: this.d.getPrefs(id).allowPathFallback, nodeExec: this.d.nodeExec, nodeIsElectron: this.d.nodeIsElectron, whereFn: this.d.whereFn };
  }

  sessionDirFor(id: ProviderId): string {
    return this.d.getPrefs(id).sessionMode === 'isolada' ? join(this.d.sessionRuntimeDir, id) : '';
  }

  private ctx(id: ProviderId, sandboxDir: string): ProviderEnvCtx {
    const sessionDir = this.sessionDirFor(id);
    if (sessionDir) {
      mkdirSync(sessionDir, { recursive: true });
      this.adapter(id).prepareSessionDir?.(sessionDir);
    }
    mkdirSync(sandboxDir, { recursive: true });
    return { sessionDir, sandboxDir, cli: resolveCli(this.adapter(id), this.resolveOpts(id)) };
  }

  private newSandbox(): string {
    const d = join(this.d.sandboxRoot, randomUUID());
    mkdirSync(d, { recursive: true });
    return d;
  }

  async info(id: ProviderId): Promise<ProviderInfo> {
    const a = this.adapter(id);
    const prefs = this.d.getPrefs(id);
    const sb = this.newSandbox();
    try {
      const ctx = this.ctx(id, sb);
      const base = {
        id,
        label: a.label,
        capabilities: a.capabilities,
        prefs: { ...prefs, models: prefs.models.length ? prefs.models : a.defaultModels },
        sessionPortability: a.sessionPortability
      };
      if (!ctx.cli) {
        return { ...base, state: 'nao_instalada', cliPath: '', cliSource: 'nenhuma', version: '', account: '', detail: 'CLI não encontrada em runtime/clis/ nem no PATH. Use "Baixar/atualizar CLI".' };
      }
      const st = await a.status(ctx);
      const models = st.availableModels?.length
        ? [...new Set([...st.availableModels, ...prefs.models])]
        : (prefs.models.length ? prefs.models : a.defaultModels);
      return { ...base, prefs: { ...base.prefs, models }, state: st.state, cliPath: ctx.cli.displayPath, cliSource: ctx.cli.source === 'runtime' ? 'runtime' : 'path', version: st.version, account: st.account, detail: st.detail, quota: st.quota };
    } finally {
      cleanSandbox(sb);
    }
  }

  async invoke(id: ProviderId, req: InvokeRequest): Promise<InvokeResult> {
    const a = this.adapter(id);
    const sb = this.newSandbox();
    try {
      const ctx = this.ctx(id, sb);
      if (!ctx.cli) return { ok: false, text: '', error: 'CLI não instalada' };
      const images = req.images.map((i) => ({ ...i, base64: i.base64 ?? readFileSync(i.path).toString('base64'), mime: i.mime || MIME[extname(i.path).toLowerCase()] || 'image/png' }));
      const inv = a.buildInvocation(ctx, { ...req, images });
      req.onData?.('info', `$ ${a.id} ${inv.args.filter((x) => x.length < 80).join(' ')}`);
      let lineBuf = '';
      const emitLine = (line: string) => {
        if (!inv.parseStreamLine || !req.onStreamEvent) return;
        if (!line.trim()) return;
        if (req.isValidExecution && !req.isValidExecution()) return;
        try {
          const events = inv.parseStreamLine(line);
          for (const ev of events) {
            if (req.isValidExecution && !req.isValidExecution()) return;
            req.onStreamEvent(ev);
          }
        } catch {
          /* falha de parse de linha cai silenciosamente para o texto completo no fim */
        }
      };
      const r = await runProcess({
        command: ctx.cli.command,
        args: [...ctx.cli.prefixArgs, ...inv.args],
        env: { ...ctx.cli.env, ...inv.env },
        cwd: req.readOnlyWorkspace || sb,
        stdin: inv.stdin,
        timeoutMs: req.timeoutMs,
        signal: req.signal,
        executionId: req.executionId,
        isValidExecution: req.isValidExecution,
        onData: (stream, text) => {
          if (req.isValidExecution && !req.isValidExecution()) return;
          req.onData?.(stream, text);
          if (stream === 'stdout' && inv.parseStreamLine && req.onStreamEvent) {
            lineBuf += text;
            const parts = lineBuf.split(/\r?\n/);
            lineBuf = parts.pop() ?? '';
            for (const part of parts) emitLine(part);
          }
        }
      });
      if (r.cancelled) return { ok: false, text: '', cancelled: true, error: 'Cancelado', exitCode: r.exitCode };
      if (r.timedOut) return { ok: false, text: '', timedOut: true, error: `Tempo esgotado (${Math.round(req.timeoutMs / 1000)}s)`, exitCode: r.exitCode };
      if (r.spawnError) return { ok: false, text: '', error: `Falha ao iniciar a CLI: ${r.spawnError}` };
      if (lineBuf.trim()) {
        emitLine(lineBuf);
        lineBuf = '';
      }
      const parsed = inv.parse(r.stdout, r.stderr);
      if (parsed.error || (r.exitCode !== 0 && !parsed.text)) {
        const rate = /rate.?limit|429|quota|too many requests/i.test(`${parsed.error ?? ''}${r.stderr}`) ? ' (limite de uso/rate limit)' : '';
        return { ok: false, text: parsed.text, error: `${parsed.error || r.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `código de saída ${r.exitCode}`}${rate}`, exitCode: r.exitCode, stderr: r.stderr, sessionId: parsed.sessionId };
      }
      return { ok: true, text: parsed.text, exitCode: r.exitCode, stderr: r.stderr, usage: parsed.usage, sessionId: parsed.sessionId };
    } finally {
      cleanSandbox(sb);
    }
  }

  /** Abre o fluxo oficial de login em um console visível, gravando no diretório de sessão portátil. */
  login(id: ProviderId): { ok: boolean; error?: string } {
    const a = this.adapter(id);
    const sb = this.newSandbox();
    const ctx = this.ctx(id, sb);
    if (!ctx.cli) return { ok: false, error: 'CLI não instalada. Baixe-a em Conexões.' };
    const args = [...ctx.cli.prefixArgs, ...a.loginArgs()];
    const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
    const line = [ctx.cli.command, ...args].map(q).join(' ');
    try {
      const child = spawn('cmd.exe', ['/d', '/c', `start "Mesa de IAs - login ${a.label}" ${line}`], {
        env: { ...process.env, ...ctx.cli.env, ...a.sessionEnv(ctx.sessionDir) },
        cwd: sb,
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: true
      });
      child.unref();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async logout(id: ProviderId): Promise<{ ok: boolean; error?: string }> {
    const a = this.adapter(id);
    const sb = this.newSandbox();
    try {
      const ctx = this.ctx(id, sb);
      if (ctx.sessionDir) {
        // remove o diretório de sessão isolada (credenciais) — o cofre será re-gravado vazio
        rmSync(ctx.sessionDir, { recursive: true, force: true });
        return { ok: true };
      }
      const args = a.logoutArgs();
      if (!ctx.cli || !args) return { ok: false, error: 'Logout não disponível neste modo; remova a credencial manualmente.' };
      const r = await runProcess({ command: ctx.cli.command, args: [...ctx.cli.prefixArgs, ...args], env: ctx.cli.env, cwd: sb, timeoutMs: 20000 });
      return { ok: r.exitCode === 0, error: r.exitCode === 0 ? undefined : r.stderr.trim() };
    } finally {
      cleanSandbox(sb);
    }
  }
}
