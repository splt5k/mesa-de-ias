import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Effort, ProviderQuota, TurnUsage } from '../../shared/types';
import { runProcess } from './runner';
import { fetchClaudeQuota, fetchCodexQuota } from './quota';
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
      const quota = await fetchClaudeQuota(ctx.sessionDir);
      return { state: 'conectado', version, account: acct, detail: 'Sessão ativa', quota };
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
      const u = obj.usage as Record<string, unknown> | undefined;
      let usage: TurnUsage | undefined;
      if (u && typeof u === 'object') {
        const inp = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
        const out = Number(u.output_tokens ?? 0);
        const total = inp + out;
        const cost = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined;
        if (total > 0 || cost !== undefined) usage = { inputTokens: inp, outputTokens: out, totalTokens: total, costUsd: cost };
      }
      if (obj.structured_output && typeof obj.structured_output === 'object') return { text: JSON.stringify(obj.structured_output), usage };
      return { text: String(obj.result ?? ''), usage };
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
  defaultModels: ['gpt-5.3-codex', 'gpt-5.2-codex', 'o4-mini'],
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
    if (m) {
      const quota = await fetchCodexQuota(ctx.sessionDir);
      return { state: 'conectado', version, account: m[1].trim(), detail: 'Sessão ativa', quota };
    }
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
      let usage: TurnUsage | undefined;
      for (const l of stdout.split(/\r?\n/)) {
        if (!l.startsWith('{')) continue;
        try {
          const o = JSON.parse(l);
          if (o.type === 'item.completed' && o.item?.type === 'agent_message') text = String(o.item.text ?? '');
          else if (o.type === 'turn.completed' && o.usage && typeof o.usage === 'object') {
            const inp = Number(o.usage.input_tokens ?? 0);
            const out = Number(o.usage.output_tokens ?? 0);
            if (inp + out > 0) usage = { inputTokens: inp, outputTokens: out, totalTokens: inp + out };
          } else if (o.type === 'turn.failed') err = String(o.error?.message ?? 'turn.failed');
          else if (o.type === 'error' && !err) err = String(o.message ?? '');
        } catch {
          /* ignora */
        }
      }
      if (!text && err) return { text: '', error: err };
      return { text, usage };
    };
    return { args, stdin: req.prompt, env: this.sessionEnv(ctx.sessionDir), parse };
  }
};

// ---------------------------------------------------------------- Gemini (Antigravity CLI)
// O Gemini CLI antigo (@google/gemini-cli) foi substituído pela Antigravity CLI ("agy"), que usa a conta Google.
const GEMINI_FAMILIES = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'];
const GEMINI_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh'];

/** Família + esforço viram o id do modelo (o agy recusa --effort junto de um id que já traz sufixo). */
export function geminiModelArgs(model: string, effort: string): string[] {
  const fam = GEMINI_FAMILIES.find((f) => f === model);
  if (fam) {
    let e = effort === 'max' ? 'xhigh' : effort || 'medium';
    if (fam === 'gemini-4-carbon' && e === 'xhigh') e = 'high'; // Carbon não tem XHigh
    return ['--model', `${fam}-${e}`];
  }
  if (model) return ['--model', model];
  return effort ? ['--effort', effort === 'max' ? 'xhigh' : effort] : [];
}

export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  label: 'Gemini (Antigravity)',
  exeNames: ['agy'],
  runtimeSubdir: 'gemini',
  defaultModels: GEMINI_FAMILIES,
  sessionPortability:
    'Usa a conta Google já autenticada na Antigravity CLI (agy) neste PC. No Windows, a sessão isolada do agy não persiste o token entre chamadas, por isso o modo Sistema é o padrão.',
  capabilities: {
    images: false,
    effort: true,
    structuredOutput: true,
    efforts: GEMINI_EFFORTS,
    validated: true,
    notes: [
      'CLI: Antigravity CLI (agy) — substitui o Gemini CLI. Prompt por stdin (stream-json), resposta em stream-json.',
      'Executa com --mode plan --sandbox em pasta vazia: ferramentas de escrita/shell negadas (validado: arquivo não é criado).',
      'Saída estruturada nativa via --json-schema. Esforço vira sufixo do modelo (ex.: gemini-4-carbon + high = gemini-4-carbon-high).',
      'Imagens: não suportadas neste modo (não simuladas).'
    ]
  },
  sessionEnv: (dir): Record<string, string> => (dir ? { USERPROFILE: dir, HOME: dir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' } : {}),
  loginArgs: () => [], // sem argumentos o agy abre o fluxo interativo de login Google
  logoutArgs: () => null,
  prepareSessionDir(dir) {
    mkdirSync(join(dir, '.gemini'), { recursive: true });
  },
  async status(ctx) {
    const env = ctx.sessionDir ? this.sessionEnv(ctx.sessionDir) : { USERPROFILE: ctx.sandboxDir, HOME: ctx.sandboxDir };
    const v = await cliRun(ctx, ['--version'], env);
    const version = firstLine(v.stdout || v.stderr);
    if (v.spawnError) return { state: 'erro', version: '', account: '', detail: v.spawnError };
    const r = await cliRun(ctx, ['usage'], env, 30000);
    const out = `${r.stdout}\n${r.stderr}`;
    if (/sign in|not (logged|signed)|log in/i.test(out)) return { state: 'desconectado', version, account: '', detail: 'Não autenticado' };
    if (/limit remaining/i.test(out)) {
      const m5h = out.match(/Gemini Models[^\r\n]*Five Hour Limit Remaining\s+(\d+)%/i);
      const mWk = out.match(/Gemini Models[^\r\n]*Weekly Limit Remaining\s+(\d+)%/i);
      const quota: ProviderQuota | undefined = m5h || mWk
        ? { fiveHourPct: m5h ? Number(m5h[1]) : undefined, weeklyPct: mWk ? Number(mWk[1]) : undefined, label: 'Gemini Models', updatedAt: new Date().toISOString() }
        : undefined;
      return { state: 'conectado', version, account: 'Conta Google (Antigravity)', detail: 'Sessão ativa', quota };
    }
    return { state: 'erro', version, account: '', detail: firstLine(out) || 'Estado de autenticação desconhecido' };
  },
  buildInvocation(ctx, req) {
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox', ...geminiModelArgs(req.model, req.effort)];
    if (req.schema) args.push('--json-schema', JSON.stringify(req.schema));
    args.push('-p=');
    const stdin = JSON.stringify({ event: 'user', message: { content: req.prompt } }) + '\n';
    const parse = (stdout: string) => {
      let res: Record<string, unknown> | null = null;
      let streamed = '';
      for (const l of stdout.split(/\r?\n/)) {
        if (!l.startsWith('{')) continue;
        try {
          const o = JSON.parse(l);
          if (o.event === 'result' && o.result) res = o.result;
          else if (o.event === 'step_update' && o.step_update?.step_type === 'agent_response' && typeof o.step_update.text_delta === 'string') streamed += o.step_update.text_delta;
        } catch {
          /* ignora */
        }
      }
      if (!res) return streamed.trim() ? { text: streamed.trim() } : { text: '', error: 'Saída da CLI sem evento de resultado.' };
      if (res.status !== 'SUCCESS') return { text: '', error: String(res.error || res.status || 'erro da CLI') };
      const u = (res.usage ?? res.token_usage) as Record<string, unknown> | undefined;
      let usage: TurnUsage | undefined;
      if (u && typeof u === 'object') {
        const inp = Number(u.input_tokens ?? u.prompt_tokens ?? 0);
        const out = Number(u.output_tokens ?? u.completion_tokens ?? 0);
        const total = Number(u.total_tokens ?? inp + out);
        if (total > 0) usage = { inputTokens: inp || undefined, outputTokens: out || undefined, totalTokens: total };
      }
      if (res.structured_output && typeof res.structured_output === 'object') return { text: JSON.stringify(res.structured_output), usage };
      const text = String(res.response ?? '').trim();
      const denied = Array.isArray(res.denied_actions) ? res.denied_actions.length : 0;
      if (!text && denied) return { text: '', error: 'O modelo tentou usar uma ferramenta (negada pelo modo somente leitura) e não respondeu.' };
      return { text, usage };
    };
    const env = ctx.sessionDir ? this.sessionEnv(ctx.sessionDir) : { USERPROFILE: ctx.sandboxDir, HOME: ctx.sandboxDir };
    return { args, stdin, env, parse };
  }
};

export const ADAPTERS = { claude: claudeAdapter, codex: codexAdapter, gemini: geminiAdapter } as const;
