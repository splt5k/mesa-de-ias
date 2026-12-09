import { useState } from 'react';
import { api, errMsg } from '../lib/api';
import { CONNECTION_LABEL, CONNECTION_TONE, roleTone } from '../lib/format';
import { toast } from '../lib/toast';
import type { Effort, MeetingDetail, ParticipantConfig, ParticipantRuntimeState, ProviderInfo } from '../lib/types';
import { Icon } from './Icon';
import { Badge, IconButton, Notice, ProviderBadge, Toggle, inputCls } from './ui';

const RUNTIME_TONE = { 'Aguardando': 'neutral', 'Analisando': 'brand', 'Respondido': 'ok', 'Erro/Timeout': 'bad' } as const;
const EFFORT_LABEL: Record<Effort, string> = { low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' };

interface Props {
  detail: MeetingDetail;
  providers: ProviderInfo[];
  compact: boolean;
  onOpenConnections: () => void;
}

export function Participants({ detail, providers, compact, onOpenConnections }: Props) {
  const [open, setOpen] = useState(!compact);
  const { meeting, run } = detail;
  const active = meeting.participants.filter((p) => p.enabled);

  const save = async (next: ParticipantConfig[]): Promise<void> => {
    try { await api().updateMeeting(meeting.id, { participants: next }); } catch (e) { toast.error(errMsg(e)); }
  };
  const patchOne = (provider: string, patch: Partial<ParticipantConfig>): void => {
    void save(meeting.participants.map((p) => (p.provider === provider ? { ...p, ...patch } : p)));
  };

  const expanded = open || !compact;

  return (
    <section className="border-b border-line bg-bg-1" aria-label="Participantes">
      <div className="flex items-center gap-2 px-3 py-1.5">
        {compact && (
          <IconButton icon={open ? 'chevronDown' : 'chevronRight'} label={open ? 'Recolher participantes' : 'Expandir participantes'} onClick={() => setOpen(!open)} />
        )}
        <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Participantes</h2>
        {!expanded && active.map((p) => <ProviderBadge key={p.provider} provider={p.provider} />)}
        <button type="button" className="ml-auto text-xs text-ink-dim underline-offset-2 hover:text-ink hover:underline" onClick={onOpenConnections}>Gerenciar conexões</button>
      </div>
      {expanded && (
        <div className="px-3 pb-2">
          {active.length === 1 && (
            <Notice tone="warn" className="mb-2">Análise individual + autocrítica — não é consenso multi-IA.</Notice>
          )}
          {active.length === 0 && <Notice tone="bad" className="mb-2">Nenhum participante ativo. Ative ao menos um provedor.</Notice>}
          <div className={`grid gap-2 ${compact ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-3'}`}>
            {meeting.participants.map((p) => {
              const info = providers.find((x) => x.id === p.provider);
              const rt = run.participants.find((x) => x.provider === p.provider);
              return <ParticipantRow key={p.provider} p={p} info={info} rtState={rt?.state} rtRole={rt?.role ?? ''} onPatch={(patch) => patchOne(p.provider, patch)} onOpenConnections={onOpenConnections} />;
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function ParticipantRow({ p, info, rtState, rtRole, onPatch, onOpenConnections }: {
  p: ParticipantConfig; info?: ProviderInfo; rtState?: ParticipantRuntimeState; rtRole: string;
  onPatch: (patch: Partial<ParticipantConfig>) => void; onOpenConnections: () => void;
}) {
  const [model, setModel] = useState(p.model);
  const [lastModel, setLastModel] = useState(p.model);
  if (p.model !== lastModel) { setLastModel(p.model); setModel(p.model); }
  const catalog = info?.prefs.models ?? [];
  const listId = `models-${p.provider}`;
  const commit = (): void => { if (model !== p.model) onPatch({ model: model.trim() }); };
  const state = info?.state;

  return (
    <div className={`rounded-md border bg-bg-2 p-2.5 ${p.enabled ? 'border-line' : 'border-line opacity-60'}`}>
      <div className="flex items-center gap-2">
        <ProviderBadge provider={p.provider} />
        <span className="truncate text-[11px] text-ink-faint">{p.label}</span>
        <span className="ml-auto"><Toggle checked={p.enabled} onChange={(v) => onPatch({ enabled: v })} label={`${p.enabled ? 'Desativar' : 'Ativar'} participante`} /></span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {state ? <Badge tone={CONNECTION_TONE[state]}>{CONNECTION_LABEL[state]}</Badge> : <Badge>Estado desconhecido</Badge>}
        {info?.account && <span className="truncate text-[11px] text-ink-dim" title={info.account}>{info.account}</span>}
        {p.enabled && state && state !== 'conectado' && (
          <button type="button" className="text-[11px] text-warn underline underline-offset-2" onClick={onOpenConnections}>conectar</button>
        )}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-0.5 block text-[11px] text-ink-faint">Modelo</span>
          <input
            className={`${inputCls} !py-1 !text-xs`} list={listId} value={model} placeholder="Padrão da CLI"
            onChange={(e) => setModel(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
          <datalist id={listId}>{catalog.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        <div>
          <span className="mb-0.5 block text-[11px] text-ink-faint">Esforço</span>
          {info?.capabilities.effort ? (
            <select className={`${inputCls} !py-1 !text-xs`} value={p.effort} onChange={(e) => onPatch({ effort: e.target.value as Effort | '' })}>
              <option value="">Padrão</option>
              {info.capabilities.efforts.map((ef) => <option key={ef} value={ef}>{EFFORT_LABEL[ef]}</option>)}
            </select>
          ) : (
            <p className="flex items-start gap-1 py-1 text-[11px] leading-tight text-warn"><Icon name="alert" size={12} className="mt-px shrink-0" /> Esforço não suportado por esta CLI.</p>
          )}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        {p.enabled && (
          <Badge tone={rtState ? RUNTIME_TONE[rtState] : 'neutral'}>
            {rtState === 'Analisando' && <span className="dot-live h-1.5 w-1.5 rounded-full bg-brand" />}
            {rtState ?? 'Aguardando'}
          </Badge>
        )}
        {rtRole && <Badge tone={roleTone(rtRole as never)}>{rtRole}</Badge>}
      </div>
    </div>
  );
}
