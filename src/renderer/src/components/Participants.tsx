import { api, errMsg } from '../lib/api';
import { PROVIDER_COLOR } from '../lib/format';
import { toast } from '../lib/toast';
import type { Effort, MeetingDetail, ParticipantConfig, ProviderId, ProviderInfo } from '../lib/types';

const EFFORT_LABEL: Record<Effort, string> = { low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' };
const INITIALS: Record<ProviderId, string> = { claude: 'C', codex: 'X', gemini: 'G' };

interface Props {
  detail: MeetingDetail;
  providers: ProviderInfo[];
  compact: boolean;
  onOpenConnections: () => void;
}

export function Participants({ detail, providers, onOpenConnections }: Props) {
  const { meeting, run } = detail;
  const active = meeting.participants.filter((p) => p.enabled);

  const save = async (next: ParticipantConfig[]): Promise<void> => {
    try { await api().updateMeeting(meeting.id, { participants: next }); } catch (e) { toast.error(errMsg(e)); }
  };
  const patchOne = (provider: string, patch: Partial<ParticipantConfig>): void => {
    void save(meeting.participants.map((p) => (p.provider === provider ? { ...p, ...patch } : p)));
  };

  return (
    <section className="border-b border-line/70 bg-bg-1/80 px-4 py-1.5" aria-label="Participantes">
      <div className="mx-auto flex w-full max-w-[860px] flex-wrap items-center gap-x-3 gap-y-1.5">
        {meeting.participants.map((p) => {
          const info = providers.find((x) => x.id === p.provider);
          const rt = run.participants.find((x) => x.provider === p.provider);
          const connected = info?.state === 'conectado';
          const thinking = rt?.state === 'Analisando';
          const hasError = rt?.state === 'Erro/Timeout';
          const models = info?.prefs.models ?? [];
          const hasCustom = Boolean(p.model && !models.includes(p.model));
          const initial = INITIALS[p.provider] ?? p.provider.charAt(0).toUpperCase();
          const dotCls = thinking
            ? 'dot-live bg-brand'
            : hasError
              ? 'bg-bad'
              : !p.enabled
                ? 'bg-ink-faint/60'
                : connected
                  ? 'bg-ok'
                  : 'bg-warn';
          const statusTitle = thinking
            ? 'Analisando'
            : hasError
              ? 'Erro ou timeout'
              : !connected
                ? 'Provedor não conectado'
                : p.enabled
                  ? 'Ativo nesta sala - clique para desativar'
                  : 'Inativo nesta sala - clique para ativar';

          return (
            <div
              key={p.provider}
              className={`flex items-center gap-1.5 rounded-full px-1 py-0.5 text-xs transition-opacity ${p.enabled ? 'text-ink' : 'text-ink-faint opacity-55'}`}
            >
              <button
                type="button"
                onClick={() => patchOne(p.provider, { enabled: !p.enabled })}
                title={statusTitle}
                className="flex items-center gap-1.5 rounded-full pr-1 hover:text-white"
              >
                <span
                  className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-bg-2 text-[11px] font-semibold"
                  style={{ color: p.enabled ? PROVIDER_COLOR[p.provider] : undefined }}
                >
                  {initial}
                  <span className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-bg-1 ${dotCls}`} />
                </span>
                <span className="font-medium">{info?.label ?? p.provider}</span>
              </button>

              {p.enabled && (
                <div className="flex items-center gap-1">
                  <select
                    aria-label={`Modelo de ${info?.label ?? p.provider}`}
                    className="max-w-[140px] rounded bg-transparent px-1 py-0.5 text-[11px] text-ink-dim hover:bg-bg-2 hover:text-ink focus:bg-bg-2 focus:text-ink focus:outline-none"
                    value={p.model}
                    onChange={(e) => patchOne(p.provider, { model: e.target.value })}
                  >
                    <option value="" className="bg-bg-1 text-ink">Modelo padrão</option>
                    {hasCustom && <option value={p.model} className="bg-bg-1 text-ink">{p.model}</option>}
                    {models.map((m) => <option key={m} value={m} className="bg-bg-1 text-ink">{m}</option>)}
                  </select>
                  {info?.capabilities.effort && (
                    <select
                      aria-label={`Esforço de ${info?.label ?? p.provider}`}
                      className="rounded bg-transparent px-1 py-0.5 text-[11px] text-ink-faint hover:bg-bg-2 hover:text-ink focus:bg-bg-2 focus:text-ink focus:outline-none"
                      value={p.effort}
                      onChange={(e) => patchOne(p.provider, { effort: e.target.value as Effort | '' })}
                    >
                      <option value="" className="bg-bg-1 text-ink">Esforço</option>
                      {info.capabilities.efforts.map((ef) => <option key={ef} value={ef} className="bg-bg-1 text-ink">{EFFORT_LABEL[ef]}</option>)}
                    </select>
                  )}
                </div>
              )}

              {p.enabled && !connected && (
                <button type="button" className="text-[11px] text-warn hover:underline" onClick={onOpenConnections}>conectar</button>
              )}
            </div>
          );
        })}

        {active.length === 0 && <span className="text-xs text-bad">Ative ao menos uma IA</span>}
        <button
          type="button"
          className="ml-auto text-[11px] text-ink-faint transition-colors hover:text-ink"
          onClick={onOpenConnections}
        >
          Conexões
        </button>
      </div>
    </section>
  );
}
