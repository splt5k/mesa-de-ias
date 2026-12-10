import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProviderQuota } from '../../shared/types';

function clampPct(used: unknown): number | undefined {
  if (typeof used !== 'number' || Number.isNaN(used)) return undefined;
  return Math.max(0, Math.min(100, Math.round(100 - used)));
}

/**
 * Consulta a cota restante (%) do Claude usando o accessToken já gravado pelo Claude Code
 * em .credentials.json. Somente leitura: nunca renova refresh_token (deixa a CLI gerenciar).
 */
export async function fetchClaudeQuota(sessionDir: string): Promise<ProviderQuota | undefined> {
  try {
    const file = join(sessionDir || join(homedir(), '.claude'), '.credentials.json');
    if (!existsSync(file)) return undefined;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      claudeAiOauth?: { accessToken?: string; expiresAt?: number };
    };
    const tok = raw.claudeAiOauth?.accessToken;
    if (!tok || tok.startsWith('sk-ant-api')) return undefined;
    const exp = raw.claudeAiOauth?.expiresAt;
    if (typeof exp === 'number' && exp > 0 && Date.now() > exp) return undefined;

    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${tok}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/2.1.0'
      },
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return undefined;
    const j = (await res.json()) as {
      five_hour?: { utilization?: number };
      seven_day?: { utilization?: number };
    };
    const fiveHourPct = clampPct(j.five_hour?.utilization);
    const weeklyPct = clampPct(j.seven_day?.utilization);
    if (fiveHourPct === undefined && weeklyPct === undefined) return undefined;
    return { fiveHourPct, weeklyPct, label: 'Claude', updatedAt: new Date().toISOString() };
  } catch {
    return undefined;
  }
}

/**
 * Consulta a cota restante (%) do Codex/ChatGPT usando o access_token já gravado pelo Codex CLI
 * em auth.json. Somente leitura: nunca renova refresh_token.
 */
export async function fetchCodexQuota(sessionDir: string): Promise<ProviderQuota | undefined> {
  try {
    const file = join(sessionDir || join(homedir(), '.codex'), 'auth.json');
    if (!existsSync(file)) return undefined;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      tokens?: { access_token?: string; account_id?: string };
    };
    const tok = raw.tokens?.access_token;
    if (!tok) return undefined;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${tok}`,
      'User-Agent': 'codex-cli'
    };
    if (raw.tokens?.account_id) headers['ChatGPT-Account-ID'] = raw.tokens.account_id;

    const res = await fetch('https://chatgpt.com/backend-api/wham/usage', {
      headers,
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return undefined;
    const j = (await res.json()) as {
      rate_limit?: {
        primary_window?: { used_percent?: number } | null;
        secondary_window?: { used_percent?: number } | null;
      };
    };
    const fiveHourPct = clampPct(j.rate_limit?.primary_window?.used_percent);
    const weeklyPct = clampPct(j.rate_limit?.secondary_window?.used_percent);
    if (fiveHourPct === undefined && weeklyPct === undefined) return undefined;
    return { fiveHourPct, weeklyPct, label: 'Codex', updatedAt: new Date().toISOString() };
  } catch {
    return undefined;
  }
}
