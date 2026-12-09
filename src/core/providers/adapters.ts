import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Effort } from '../../shared/types';
import { runProcess } from './runner';
import type { InvokeRequest, ProviderAdapter, ProviderEnvCtx, ProviderStatusResult } from './types';

function cliRun(ctx: ProviderEnvCtx, args: string[], env: Record<string, string>, timeoutMs = 20000) {
  const cli = ctx.cli!;
  return runProcess({
    command: cli.command,
    args: [...cli.prefixArgs, ...args],
    env: { ...cli.env, ...env },
    cwd: ctx.sandboxDir,
    timeoutMs
  });
}

const firstLine = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';

function lastJsonObject(text: string): Record<string, unknown> | null {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    /* tenta achar o último objeto */
  }
  const i = t.indexOf('{');
  if (i >= 0) {
    try {
      return JSON.parse(t.slice(i));
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------- Claude
export const claudeAdapter: ProviderAdapter = {
  id: 'claude',
  label: 'Claude',
  exeNames: ['claude'],
  runtimeSubdir: 'claude',
  defaultModels: ['sonnet', 'opus', 'haiku'],
  sessionPortability:
    'A credencial é um arquivo (.credentials.json) dentro de CLAUDE_CONFIG_DIR: a sessão viaja pronta no pendrive (cofre criptografado). Se o token expirar, basta reconectar por OAuth.',
  capabilities: {
    images: true,
    effort: true,
    structuredOutput: true,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    validated: true,
    notes: [
      'Executa sem ferramentas (--tools ""): sem escrita, shell ou leitura de disco.',
      'Saída estruturada nativa via --json-schema.',
      'Binário nativo (claude.exe): não usa ELECTRON_RUN_AS_NODE.'
    ]
  },
  sessionEnv: (dir): Record<string, string> => (dir ? { CLAUDE_CONFIG_DIR: dir } : {}),
  loginArgs: () => ['auth', 'login'],
  logoutArgs: () => ['auth', 'logout'],
  async status(ctx): Promise<ProviderStatusResult> {
    const env = this.sessionEnv(ctx.sessionDir);
    const v = await cliRun(ctx, ['--version'], env);
    const version = firstLine(v.stdout);
    if (v.spawnError || (v.exitCode !== 0 && !version)) return { state: 'erro', version: '', account: '', detail: v.spawnError || firstLine(v.stderr) };
    const r = await cliRun(ctx, ['auth', 'status'], env);
    const j = lastJsonObject(r.stdout);
    if (j && j.loggedIn === true) {
      const acct = [j.email, j.orgName, j.authMethod].filter((x) => typeof x === 'string' && x).join(' · ');
      return { state: 'conectado', version, account: acct, detail: 'Sessão ativa' };
    }
    if (j && j.loggedIn === false) return { state: 'desconectado', version, account: '', detail: 'Não autenticado' };
    return { state: 'erro', version, account: '', detail: firstLine(r.stderr) || 'Não foi possível ler o estado de autenticação' };
  },
  buildInvocation(ctx, req: InvokeRequest) {
    const args = ['-p', '--tools', '', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--setting-sources', ''];
    if (req.model) args.push('--model', req.model);
    if (req.effort) args.push('--effort', req.effort);
    if (req.schema) args.push('--json-schema', JSON.stringify(req.schema));
    let stdin = req.prompt;
    const imgs = req.images.filter((i) => i.base64);
    if (imgs.length) {
      args.push('--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose');
      const content: unknown[] = [{ type: 'text', text: req.prompt }];
      for (const i of imgs) content.push({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } });
      stdin = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
    } else {
      args.push('--output-format', 'json');
    }
    const parse = (stdout: string) => {
      // json: objeto único; stream-json: linhas — procurar o evento "result"
      let obj: Record<string, unknown> | null = null;
      const lines = stdout.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      for (const l of lines.reverse()) {
        try {
          const o = JSON.parse(l);
          if (o && o.type === 'result') {
            obj = o;
            break;
          }
        } catch {
          /* ignora */
        }
      }
      if (!obj) obj = lastJsonObject(stdout);
      if (!obj) return { text: '', error: 'Saída da CLI não é JSON válido.' };
      if (obj.is_error === true) return { text: '', error: String(obj.result ?? obj.terminal_reason ?? 'erro da CLI') };
      if (obj.structured_output && typeof obj.structured_output === 'object') return { text: JSON.stringify(obj.structured_output) };
      return { text: String(obj.result ?? '') };
    };
    return { args, stdin, env: this.sessionEnv(ctx.sessionDir), parse };
  }
};

// ---------------------------------------------------------------- Codex
const CODEX_EFFORTS: Effort[] = ['low', 'medium', 'high'];
export const codexAdapter: ProviderAdapter = {
  id: 'codex',
  label: 'OpenAI / Codex',
  exeNames: ['codex'],
  runtimeSubdir: 'codex',
  defaultModels: [],
  sessionPortability:
    'A credencial é o arquivo auth.json dentro de CODEX_HOME: a sessão viaja pronta no pendrive (cofre criptografado).',
  capabilities: {
    images: true,
    effort: true,
    structuredOutput: true,
    efforts: CODEX_EFFORTS,
    validated: true,
    notes: [
      'Sandbox read-only, cwd vazio, ferramenta de shell desligada (--disable shell_tool/unified_exec, apps off): validado — o modelo responde que não há shell.',
      'Sem modelo escolhido, usa o padrão da conta (o modelo do config.toml do usuário é ignorado).',
      'Saída estruturada via --output-schema (modo estrito).'
    ]
  },
  sessionEnv: (dir): Record<string, string> => (dir ? { CODEX_HOME: dir } : {}),
  loginArgs: () => ['login'],
  logoutArgs: () => ['logout'],
  async status(ctx) {
    const env = this.sessionEnv(ctx.sessionDir);
    const v = await cliRun(ctx, ['--version'], env);
    const version = firstLine(v.stdout).replace(/^codex-cli\s*/i, '');
    if (v.spawnError) return { state: 'erro', version: '', account: '', detail: v.spawnError };
    const r = await cliRun(ctx, ['login', 'status'], env);
    const out = `${r.stdout}\n${r.stderr}`;
    if (/not logged in/i.test(out)) return { state: 'desconectado', version, account: '', detail: 'Não autenticado' };
    const m = out.match(/Logged in using ([^\r\n]+)/i);
    if (m) return { state: 'conectado', version, account: m[1].trim(), detail: 'Sessão ativa' };
    return { state: 'erro', version, account: '', detail: firstLine(out) || 'Estado desconhecido' };
  },
  buildInvocation(ctx, req) {
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec', '-c', 'features.apps=false', '--json', '-C', ctx.sandboxDir];
    if (req.model) args.push('-m', req.model);
    if (req.effort) args.push('-c', `model_reasoning_effort="${req.effort === 'xhigh' || req.effort === 'max' ? 'high' : req.effort}"`);
    if (req.schema) {
      const f = join(ctx.sandboxDir, 'schema.json');
      mkdirSync(ctx.sandboxDir, { recursive: true });
      writeFileSync(f, JSON.stringify(req.schema));
      args.push('--output-schema', f);
    }
    for (const i of req.images) args.push('-i', i.path);
    args.push('-');
    const parse = (stdout: string) => {
      let text = '';
      let err = '';
      for (const l of stdout.split(/\r?\n/)) {
        if (!l.startsWith('{')) continue;
        try {
          const o = JSON.parse(l);
          if (o.type === 'item.completed' && o.item?.type === 'agent_message') text = String(o.item.text ?? '');
          else if (o.type === 'turn.failed') err = String(o.error?.message ?? 'turn.failed');
          else if (o.type === 'error' && !err) err = String(o.message ?? '');
        } catch {
          /* ignora */
        }
      }
      if (!text && err) return { text: '', error: err };
      return { text };
    };
    return { args, stdin: req.prompt, env: this.sessionEnv(ctx.sessionDir), parse };
  }
};

// ---------------------------------------------------------------- Gemini
export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  label: 'Gemini',
  exeNames: ['gemini'],
  runtimeSubdir: 'gemini',
  defaultModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  sessionPortability:
    'Esperado: credencial OAuth em arquivo dentro de GEMINI_CLI_HOME/.gemini (portátil). NÃO VALIDADO em login real (sem conta autenticada neste PC).',
  capabilities: {
    images: false,
    effort: false,
    structuredOutput: false,
    efforts: [],
    validated: false,
    notes: [
      'CLI 0.73.0 baixada e flags confirmadas (-p, --output-format json, --approval-mode plan, GEMINI_CLI_HOME). Autenticação e resposta real NÃO foram testadas (sem login neste PC).',
      'Imagens e esforço de raciocínio: não suportados neste modo (não simulados).',
      'Sem schema nativo: o JSON é exigido no prompt e validado pelo app (1 correção automática).',
      'Modo read-only (--approval-mode plan) + ferramentas nativas desabilitadas na configuração isolada; o prompt também proíbe ferramentas.'
    ]
  },
  sessionEnv: (dir): Record<string, string> => (dir ? { GEMINI_CLI_HOME: dir } : {}),
  loginArgs: () => [],
  logoutArgs: () => null,
  prepareSessionDir(dir) {
    // desabilita ferramentas nativas na configuração isolada (best-effort, não validado)
    const g = join(dir, '.gemini');
    mkdirSync(g, { recursive: true });
    const f = join(g, 'settings.json');
    if (!existsSync(f)) writeFileSync(f, JSON.stringify({ tools: { core: [] }, general: { disableAutoUpdate: true }, privacy: { usageStatisticsEnabled: false } }, null, 2));
  },
  async status(ctx) {
    const env = this.sessionEnv(ctx.sessionDir);
    const v = await cliRun(ctx, ['--version'], env);
    if (v.spawnError || v.exitCode !== 0) return { state: 'erro', version: '', account: '', detail: v.spawnError || firstLine(v.stderr) || 'Falha ao executar' };
    const version = firstLine(v.stdout);
    const creds = ctx.sessionDir ? join(ctx.sessionDir, '.gemini', 'oauth_creds.json') : join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.gemini', 'oauth_creds.json');
    if (existsSync(creds)) return { state: 'conectado', version, account: 'OAuth (arquivo de credencial presente)', detail: 'Credencial encontrada (validade só é confirmada no teste de conexão)' };
    return { state: 'desconectado', version, account: '', detail: 'Sem credencial OAuth' };
  },
  buildInvocation(ctx, req) {
    const args = ['-p', ' ', '--output-format', 'json', '--approval-mode', 'plan'];
    if (req.model) args.push('-m', req.model);
    const parse = (stdout: string) => {
      const j = lastJsonObject(stdout);
      if (j && typeof j.response === 'string') return { text: j.response };
      if (j && j.error) return { text: '', error: JSON.stringify(j.error) };
      return { text: stdout.trim() };
    };
    return { args, stdin: req.prompt, env: this.sessionEnv(ctx.sessionDir), parse };
  }
};

export const ADAPTERS = { claude: claudeAdapter, codex: codexAdapter, gemini: geminiAdapter } as const;
