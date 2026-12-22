import { DEFAULT_LIMITS, type AppSettings, type ProviderId, type ProviderPrefs } from '../../shared/types';
import type { AuthService } from './auth';
import { writeJsonAtomic } from '../storage/atomic';

const prefs = (models: string[], sessionMode: ProviderPrefs['sessionMode'] = 'isolada'): ProviderPrefs => ({
  model: '', effort: '', sessionMode, allowPathFallback: true, models
});

export function defaultSettings(ownerName = ''): AppSettings {
  return {
    ownerName,
    autoLockMinutes: 15,
    defaultLimits: { ...DEFAULT_LIMITS },
    sendOnEnter: true,
    providers: {
      claude: prefs(['sonnet', 'opus', 'haiku'], 'isolada'),
      codex: prefs(['gpt-5.3-codex', 'gpt-5.2-codex', 'o4-mini'], 'isolada'),
      gemini: prefs(['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'], 'sistema')
    },
    panels: { left: true, right: false, bottom: false },
    window: { width: 1360, height: 860 }
  };
}

/** Configurações vivem em config.json (campo settings), ao lado do hash da senha. */
export class SettingsStore {
  private cache: AppSettings | null = null;
  constructor(private auth: AuthService, private configFile: string) {}

  get(): AppSettings {
    const cfg = this.auth.readConfig();
    const base = defaultSettings(cfg?.ownerName ?? '');
    const saved = (cfg?.settings ?? {}) as Partial<AppSettings>;
    const merged: AppSettings = {
      ...base, ...saved, ownerName: cfg?.ownerName ?? base.ownerName,
      defaultLimits: { ...base.defaultLimits, ...(saved.defaultLimits ?? {}) },
      panels: { ...base.panels, ...(saved.panels ?? {}) },
      window: { ...base.window, ...(saved.window ?? {}) },
      providers: {
        claude: { ...base.providers.claude, ...(saved.providers?.claude ?? {}) },
        codex: { ...base.providers.codex, ...(saved.providers?.codex ?? {}) },
        gemini: { ...base.providers.gemini, ...(saved.providers?.gemini ?? {}) }
      }
    };
    this.cache = merged;
    return merged;
  }

  prefs(id: ProviderId): ProviderPrefs {
    return (this.cache ?? this.get()).providers[id];
  }

  save(patch: Partial<AppSettings>) {
    const cfg = this.auth.readConfig();
    if (!cfg) return; // antes da configuração inicial não há onde gravar
    const cur = this.get();
    const next: AppSettings = { ...cur, ...patch, providers: { ...cur.providers, ...(patch.providers ?? {}) }, panels: { ...cur.panels, ...(patch.panels ?? {}) }, window: { ...cur.window, ...(patch.window ?? {}) }, defaultLimits: { ...cur.defaultLimits, ...(patch.defaultLimits ?? {}) } };
    const { ownerName: _o, ...rest } = next;
    void _o;
    cfg.settings = rest as unknown as Record<string, unknown>;
    writeJsonAtomic(this.configFile, cfg);
    this.cache = null;
  }
}
