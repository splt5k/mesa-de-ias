import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Effort, ProviderQuota, TurnUsage } from '../../shared/types';
import { runProcess } from './runner';
import { fetchClaudeQuota, fetchCodexQuota } from './quota';
import type { InvokeRequest, NormalizedStreamEvent, ProviderAdapter, ProviderEnvCtx, ProviderStatusResult } from './types';

function parseClaudeUsage(obj: Record<string, unknown>): TurnUsage | undefined {
  const u = obj.usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== 'object') return undefined;
  const cacheRead = typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : Number(u.cache_read_input_tokens ?? 0);
  const cacheCreate = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : Number(u.cache_creation_input_tokens ?? 0);
  const inp = Number(u.input_tokens ?? 0) + cacheRead + cacheCreate;
  const out = Number(u.output_tokens ?? 0);
  const total = inp + out;
  const cost = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined;
  if (total <= 0 && cost === undefined) return undefined;
  const usage: TurnUsage = { inputTokens: inp, outputTokens: out, totalTokens: total, costUsd: cost, estimated: false };
  if (cacheRead > 0) usage.cacheReadTokens = cacheRead;
  if (cacheCreate > 0) usage.cacheCreationTokens = cacheCreate;
  return usage;
}

function parseCodexUsage(u: unknown): TurnUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const rec = u as Record<string, unknown>;
  const inp = Number(rec.input_tokens ?? 0);
  const out = Number(rec.output_tokens ?? 0);
  const cacheRead = Number(rec.cached_input_tokens ?? 0);
  if (inp + out <= 0 && cacheRead <= 0) return undefined;
  const usage: TurnUsage = { inputTokens: inp, outputTokens: out, totalTokens: inp + out, estimated: false };
  if (cacheRead > 0) usage.cacheReadTokens = cacheRead;
  return usage;
}

function parseGeminiUsage(res: Record<string, unknown>): TurnUsage | undefined {
  const u = (res.usage ?? res.token_usage) as Record<string, unknown> | undefined;
  if (!u || typeof u !== 'object') return undefined;
  const inp = Number(u.input_tokens ?? u.prompt_tokens ?? 0);
  const out = Number(u.output_tokens ?? u.completion_tokens ?? 0);
  const cacheRead = Number(u.cached_tokens ?? 0);
  const total = Number(u.total_tokens ?? inp + out);
  if (total <= 0 && cacheRead <= 0) return undefined;
  const usage: TurnUsage = { inputTokens: inp || undefined, outputTokens: out || undefined, totalTokens: total, estimated: false };
  if (cacheRead > 0) usage.cacheReadTokens = cacheRead;
  return usage;
}

/** Converte uma linha JSONL do Claude Code em eventos de stream normalizados. */
export function parseClaudeStreamLine(line: string): NormalizedStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return [];
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }
  const events: NormalizedStreamEvent[] = [];
  if (o.type === 'stream_event') {
    const ev = o.event as Record<string, unknown> | undefined;
    const delta = ev?.delta as Record<string, unknown> | undefined;
    if (typeof delta?.text === 'string' && delta.text) {
      events.push({ type: 'text_delta', text: delta.text });
    }
  } else if (o.type === 'assistant') {
    const msg = o.message as Record<string, unknown> | undefined;
    const content = msg?.content;
    if (Array.isArray(content)) {
      for (const item of content) {
        if (!item || typeof item !== 'object') continue;
        const c = item as Record<string, unknown>;
        if (c.type === 'text' && typeof c.text === 'string' && c.text) {
          events.push({ type: 'text_delta', text: c.text });
        } else if (c.type === 'tool_use') {
          events.push({ type: 'tool', name: String(c.name ?? 'tool'), status: 'running' });
        }
      }
    }
  } else if (o.type === 'result') {
    const usage = parseClaudeUsage(o);
    if (o.is_error === true) {
      events.push({ type: 'done', error: String(o.result ?? o.terminal_reason ?? 'erro da CLI'), usage });
    } else {
      const text = o.structured_output && typeof o.structured_output === 'object' ? JSON.stringify(o.structured_output) : String(o.result ?? '');
      events.push({ type: 'done', text, usage });
    }
  }
  return events;
}

/** Converte uma linha JSONL do Codex CLI em eventos de stream normalizados. */
export function parseCodexStreamLine(line: string): NormalizedStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return [];
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }
  const events: NormalizedStreamEvent[] = [];
  if (o.type === 'item.updated' || o.type === 'item.completed') {
    const item = o.item as Record<string, unknown> | undefined;
    if (item && typeof item === 'object') {
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
        events.push({ type: 'text_delta', text: item.text });
      } else if (item.type === 'command_execution' || item.type === 'tool_call' || item.type === 'mcp_tool_call') {
        const status = String(item.status ?? (o.type === 'item.completed' ? 'completed' : 'running'));
        const name = String(item.tool ?? item.name ?? item.command ?? item.type);
        events.push({ type: 'tool', name, status });
      }
    }
  } else if (o.type === 'turn.completed') {
    const usage = parseCodexUsage(o.usage);
    events.push({ type: 'done', usage });
  } else if (o.type === 'turn.failed') {
    const err = o.error as Record<string, unknown> | undefined;
    events.push({ type: 'done', error: String(err?.message ?? 'turn.failed') });
  } else if (o.type === 'error') {
    events.push({ type: 'done', error: String(o.message ?? 'erro da CLI') });
  }
  return events;
}

/** Converte uma linha JSONL do Gemini (agy) em eventos de stream normalizados. */
export function parseGeminiStreamLine(line: string): NormalizedStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return [];
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }
  const events: NormalizedStreamEvent[] = [];
  if (o.event === 'step_update' && o.step_update && typeof o.step_update === 'object') {
    const su = o.step_update as Record<string, unknown>;
    const stepType = typeof su.step_type === 'string' ? su.step_type : '';
    if (stepType === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta) {
      events.push({ type: 'text_delta', text: su.text_delta });
    } else if (stepType && /tool|action|command|read|write|search|grep|glob|file/i.test(stepType)) {
      events.push({ type: 'tool', name: String(su.tool_name ?? su.name ?? stepType), status: String(su.status ?? 'running') });
    }
  } else if (o.event === 'result' && o.result && typeof o.result === 'object') {
    const res = o.result as Record<string, unknown>;
    const usage = parseGeminiUsage(res);
    if (res.status !== 'SUCCESS') {
      events.push({ type: 'done', error: String(res.error || res.status || 'erro da CLI'), usage });
    } else {
      const text = res.structured_output && typeof res.structured_output === 'object' ? JSON.stringify(res.structured_output) : String(res.response ?? '').trim();
      events.push({ type: 'done', text, usage });
    }
  }
  return events;
}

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

/** Lê os modelos disponíveis no catálogo em cache do Claude Code (`cache/model-catalog/*.json`). */
export function readClaudeCatalogModels(sessionDir?: string): string[] {
  const dirs = [sessionDir ? join(sessionDir, 'cache', 'model-catalog') : '', join(homedir(), '.claude', 'cache', 'model-catalog')].filter(Boolean);
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let bestFetched = -1;
    let bestIds: string[] = [];
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json') || name.endsWith('.badges.json') || name === 'published-floor.json') continue;
        try {
          const d = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { fetchedAt?: number; catalog?: { config?: { models?: { id?: string }[] } } };
          const models = d?.catalog?.config?.models;
          if (!Array.isArray(models) || !models.length) continue;
          const fetched = typeof d.fetchedAt === 'number' ? d.fetchedAt : 0;
          if (fetched >= bestFetched) {
            bestFetched = fetched;
            bestIds = models.map((m) => (typeof m?.id === 'string' ? m.id.trim() : '')).filter(Boolean);
          }
        } catch { /* ignora */ }
      }
    } catch { /* ignora */ }
    if (bestIds.length) {
      const aliases = ['sonnet', 'opus', 'haiku'];
      if (bestIds.some((id) => id.includes('fable'))) aliases.push('fable');
      return [...new Set([...aliases, ...bestIds])];
    }
  }
  return [];
}

/** Lê os modelos visíveis do cache local da Codex CLI (`models_cache.json`). */
export function readCodexCachedModels(sessionDir?: string): string[] {
  const files = [sessionDir ? join(sessionDir, 'models_cache.json') : '', join(homedir(), '.codex', 'models_cache.json')].filter(Boolean);
  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as { models?: { slug?: string; visibility?: string }[] };
      const list = (d?.models ?? [])
        .filter((m) => typeof m?.slug === 'string' && m.slug.trim() && m.visibility === 'list')
        .map((m) => m.slug!.trim());
      if (list.length) return [...new Set(list)];
    } catch { /* ignora */ }
  }
  return [];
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
  parseStreamLine: parseClaudeStreamLine,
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
      const availableModels = readClaudeCatalogModels(ctx.sessionDir);
      return { state: 'conectado', version, account: acct, detail: 'Sessão ativa', quota, availableModels: availableModels.length ? availableModels : undefined };
    }
    if (j && j.loggedIn === false) return { state: 'desconectado', version, account: '', detail: 'Não autenticado' };
    return { state: 'erro', version, account: '', detail: firstLine(r.stderr) || 'Não foi possível ler o estado de autenticação' };
  },
  buildInvocation(ctx, req: InvokeRequest) {
    const readOnlyMode = Boolean(req.readOnlyWorkspace);
    const args = readOnlyMode
      ? ['-p', '--allowedTools', 'Read,Grep,Glob']
      : ['-p', '--tools', ''];
    if (!req.resumeSession) args.push('--no-session-persistence');
    else if (req.sessionId) args.push('--resume', req.sessionId);
    args.push('--disable-slash-commands', '--strict-mcp-config', '--setting-sources', '');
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
    } else if (readOnlyMode && !req.schema) {
      args.push('--output-format', 'stream-json', '--verbose', '--include-partial-messages');
    } else {
      args.push('--output-format', 'json');
    }
    const parse = (stdout: string) => {
      // json: objeto único; stream-json: linhas - procurar o evento "result"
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
      const sessionId = typeof obj.session_id === 'string' && obj.session_id ? obj.session_id : undefined;
      if (obj.is_error === true) return { text: '', error: String(obj.result ?? obj.terminal_reason ?? 'erro da CLI'), sessionId };
      const usage = parseClaudeUsage(obj);
      if (obj.structured_output && typeof obj.structured_output === 'object') return { text: JSON.stringify(obj.structured_output), usage, sessionId };
      return { text: String(obj.result ?? ''), usage, sessionId };
    };
    return { args, stdin, env: this.sessionEnv(ctx.sessionDir), parse, parseStreamLine: parseClaudeStreamLine };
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
  parseStreamLine: parseCodexStreamLine,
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
      const availableModels = readCodexCachedModels(ctx.sessionDir);
      return { state: 'conectado', version, account: m[1].trim(), detail: 'Sessão ativa', quota, availableModels: availableModels.length ? availableModels : undefined };
    }
    return { state: 'erro', version, account: '', detail: firstLine(out) || 'Estado desconhecido' };
  },
  buildInvocation(ctx, req) {
    const cwd = req.readOnlyWorkspace || ctx.sandboxDir;
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec', '-c', 'features.apps=false', '--json', '-C', cwd];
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
      let sessionId: string | undefined;
      for (const l of stdout.split(/\r?\n/)) {
        if (!l.startsWith('{')) continue;
        try {
          const o = JSON.parse(l);
          if (o.type === 'thread.started' && typeof o.thread_id === 'string' && o.thread_id) sessionId = o.thread_id;
          else if (o.type === 'item.completed' && o.item?.type === 'agent_message') text = String(o.item.text ?? '');
          else if (o.type === 'turn.completed') {
            const parsedUsage = parseCodexUsage(o.usage);
            if (parsedUsage) usage = parsedUsage;
          } else if (o.type === 'turn.failed') err = String(o.error?.message ?? 'turn.failed');
          else if (o.type === 'error' && !err) err = String(o.message ?? '');
        } catch {
          /* ignora */
        }
      }
      if (!text && err) return { text: '', error: err, sessionId };
      return { text, usage, sessionId };
    };
    return { args, stdin: req.prompt, env: this.sessionEnv(ctx.sessionDir), parse, parseStreamLine: parseCodexStreamLine };
  }
};

// ---------------------------------------------------------------- Gemini (Antigravity CLI)
// O Gemini CLI antigo (@google/gemini-cli) foi substituído pela Antigravity CLI ("agy"), que usa a conta Google.
const GEMINI_FAMILIES = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'];
const GEMINI_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh'];
const knownAgyModels = new Set<string>();

/** Extrai famílias de modelos a partir da saída de `agy models` e atualiza o cache de IDs válidos. */
export function parseAgyModels(output: string): string[] {
  const ids: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !line.includes('\t')) continue;
    const id = line.split('\t')[0].trim();
    if (!id || /\s/.test(id)) continue;
    ids.push(id);
  }
  if (!ids.length) return [];
  knownAgyModels.clear();
  for (const id of ids) knownAgyModels.add(id);
  const families: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const fam = id.replace(/-(low|medium|high|xhigh)$/, '');
    if (!seen.has(fam)) {
      seen.add(fam);
      families.push(fam);
    }
  }
  return families;
}

/** Família + esforço viram o id do modelo (o agy recusa --effort junto de um id que já traz sufixo). */
export function geminiModelArgs(model: string, effort: string): string[] {
  if (!model) return effort ? ['--effort', effort === 'max' ? 'xhigh' : effort] : [];
  if (/-(low|medium|high|xhigh)$/.test(model)) return ['--model', model];
  let e = effort === 'max' ? 'xhigh' : effort || 'medium';
  if (knownAgyModels.size > 0) {
    const hasVariants = (['low', 'medium', 'high', 'xhigh'] as const).some((s) => knownAgyModels.has(`${model}-${s}`));
    if (hasVariants) {
      if (!knownAgyModels.has(`${model}-${e}`) && e === 'xhigh' && knownAgyModels.has(`${model}-high`)) e = 'high';
      if (knownAgyModels.has(`${model}-${e}`)) return ['--model', `${model}-${e}`];
    }
    if (knownAgyModels.has(model)) return ['--model', model];
  }
  const fam = GEMINI_FAMILIES.find((f) => f === model) ?? (/^claude-/.test(model) ? model : '');
  if (fam) {
    if ((fam === 'gemini-4-carbon' || fam.startsWith('claude-')) && e === 'xhigh') e = 'high';
    return ['--model', `${fam}-${e}`];
  }
  return ['--model', model];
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
  parseStreamLine: parseGeminiStreamLine,
  prepareSessionDir(dir) {
    mkdirSync(join(dir, '.gemini'), { recursive: true });
  },
  async status(ctx) {
    const env = this.sessionEnv(ctx.sessionDir);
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
      const mods = await cliRun(ctx, ['models'], env, 15000);
      const availableModels = parseAgyModels(`${mods.stdout}\n${mods.stderr}`);
      return { state: 'conectado', version, account: 'Conta Google (Antigravity)', detail: 'Sessão ativa', quota, availableModels: availableModels.length ? availableModels : undefined };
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
      const sessionId = typeof res.conversation_id === 'string' && res.conversation_id
        ? res.conversation_id
        : (typeof res.session_id === 'string' && res.session_id ? res.session_id : undefined);
      if (res.status !== 'SUCCESS') return { text: '', error: String(res.error || res.status || 'erro da CLI'), sessionId };
      const usage = parseGeminiUsage(res);
      if (res.structured_output && typeof res.structured_output === 'object') return { text: JSON.stringify(res.structured_output), usage, sessionId };
      const text = String(res.response ?? '').trim();
      const denied = Array.isArray(res.denied_actions) ? res.denied_actions.length : 0;
      if (!text && denied) return { text: '', error: 'O modelo tentou usar uma ferramenta (negada pelo modo somente leitura) e não respondeu.', sessionId };
      return { text, usage, sessionId };
    };
    const env = this.sessionEnv(ctx.sessionDir);
    return { args, stdin, env, parse, parseStreamLine: parseGeminiStreamLine };
  }
};

export const ADAPTERS = { claude: claudeAdapter, codex: codexAdapter, gemini: geminiAdapter } as const;
