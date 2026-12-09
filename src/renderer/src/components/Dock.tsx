import { useCallback, useRef } from 'react';
import type { RunSnapshot } from '../lib/types';
import { AiTerminal } from './AiTerminal';
import { SshPanel } from './SshPanel';
import { WebPanel } from './WebPanel';
import { Button, IconButton, Tabs } from './ui';

export type DockTab = 'ai' | 'ssh' | 'web';

interface Props {
  meetingId: string;
  run: RunSnapshot;
  tab: DockTab;
  onTab: (t: DockTab) => void;
  height: number;
  onHeight: (h: number) => void;
  maxHeight: number;
  split: boolean;
  onToggleSplit: () => void;
  onClose: () => void;
}

export function Dock({ meetingId, run, tab, onTab, height, onHeight, maxHeight, split, onToggleSplit, onClose }: Props) {
  const drag = useRef<{ y: number; h: number } | null>(null);

  const onMove = useCallback((e: PointerEvent): void => {
    if (!drag.current) return;
    onHeight(Math.min(maxHeight, Math.max(140, drag.current.h + (drag.current.y - e.clientY))));
  }, [onHeight, maxHeight]);

  const start = (e: React.PointerEvent): void => {
    drag.current = { y: e.clientY, h: height };
    const up = (): void => {
      drag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
    e.preventDefault();
  };

  return (
    <section className="flex shrink-0 flex-col border-t border-line bg-bg-1" style={{ height }} aria-label="Console e recursos ao vivo">
      <div
        role="separator" aria-orientation="horizontal" aria-label="Redimensionar painel inferior" tabIndex={0}
        className="h-1.5 shrink-0 cursor-row-resize bg-transparent hover:bg-brand/40"
        onPointerDown={start}
        onKeyDown={(e) => { if (e.key === 'ArrowUp') onHeight(Math.min(maxHeight, height + 20)); if (e.key === 'ArrowDown') onHeight(Math.max(140, height - 20)); }}
      />
      <div className="flex items-center gap-2 border-b border-line px-2 py-1">
        <Tabs
          value={tab} onChange={onTab}
          tabs={[{ id: 'ai', label: 'Terminal das IAs' }, { id: 'ssh', label: 'Terminal SSH' }, { id: 'web', label: 'Navegador Web' }]}
        />
        <span className="ml-auto"><IconButton icon="chevronDown" label="Recolher painel inferior" onClick={onClose} /></span>
      </div>
      <div className="min-h-0 flex-1">
        {tab === 'ai' && <AiTerminal meetingId={meetingId} run={run} />}
        {tab === 'ssh' && <SshPanel meetingId={meetingId} />}
        {tab === 'web' && (split ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-dim">
            O navegador está em Split View ao lado da sala de debate.
            <Button onClick={onToggleSplit}>Voltar ao dock</Button>
          </div>
        ) : <WebPanel meetingId={meetingId} split={false} onToggleSplit={onToggleSplit} />)}
      </div>
    </section>
  );
}
