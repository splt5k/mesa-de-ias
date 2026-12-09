import type { MeetingDetail } from '../lib/types';
import { ActionsTab } from './ActionsTab';
import { ContextTab } from './ContextTab';
import { RulesTab } from './RulesTab';
import { SummaryTab } from './SummaryTab';
import { Tabs } from './ui';

export type RightTab = 'resumo' | 'contexto' | 'acoes' | 'regras';

export function RightPanel({ detail, tab, onTab, onOpenSsh }: { detail: MeetingDetail | null; tab: RightTab; onTab: (t: RightTab) => void; onOpenSsh: () => void }) {
  const pending = detail?.actions.filter((a) => a.status === 'pendente').length ?? 0;
  return (
    <aside className="flex h-full w-full flex-col bg-bg-1" aria-label="Quadro da reunião">
      <div className="border-b border-line px-3 py-2">
        <Tabs
          value={tab} onChange={onTab}
          tabs={[
            { id: 'resumo', label: 'Resumo & Veredito' },
            { id: 'contexto', label: 'Contexto & Recursos', count: detail?.context.length },
            { id: 'acoes', label: 'Ações & Log', count: pending },
            { id: 'regras', label: 'Regras & Limites' }
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-3">
        {!detail ? <p className="py-10 text-center text-xs text-ink-faint">Selecione uma reunião.</p> : (
          <>
            {tab === 'resumo' && <SummaryTab detail={detail} />}
            {tab === 'contexto' && <ContextTab detail={detail} onOpenSsh={onOpenSsh} />}
            {tab === 'acoes' && <ActionsTab detail={detail} />}
            {tab === 'regras' && <RulesTab key={detail.meeting.id} meeting={detail.meeting} />}
          </>
        )}
      </div>
    </aside>
  );
}
