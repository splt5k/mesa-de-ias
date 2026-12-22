import { useMemo, useRef, useState, type DragEvent } from 'react';
import { api } from '../lib/api';
import type { MeetingDetail, ProviderInfo, StreamChunkEvent } from '../lib/types';
import { Composer } from './Composer';
import { Dock, type DockTab } from './Dock';
import { useAddPaths } from './FolderTreeModal';
import { Icon } from './Icon';
import { Participants } from './Participants';
import { Room } from './Room';
import { WebPanel } from './WebPanel';

interface Props {
  detail: MeetingDetail;
  providers: ProviderInfo[];
  compact: boolean;
  online: boolean;
  sendOnEnter: boolean;
  liveStreams: Record<string, StreamChunkEvent>;
  onReload?: () => void;
  dockOpen: boolean;
  dockTab: DockTab;
  dockHeight: number;
  dockMaxHeight: number;
  split: boolean;
  onDockTab: (t: DockTab) => void;
  onDockHeight: (h: number) => void;
  onCloseDock: () => void;
  onToggleSplit: () => void;
  onOpenConnections: () => void;
  onOpenSummary: () => void;
}

const hasFiles = (e: DragEvent): boolean => [...e.dataTransfer.types].includes('Files');

export function MeetingView(p: Props) {
  const { detail } = p;
  const { addPaths, modal } = useAddPaths(detail.meeting.id);
  const [dragging, setDragging] = useState(false);
  const [editLastSignal, setEditLastSignal] = useState(0);
  const depth = useRef(0);

  const activeBranchId = detail.activeBranchId ?? detail.meeting.activeBranchId ?? 'main';

  const totalUsage = useMemo(() => {
    let input = 0;
    let output = 0;
    let costUsd = 0;
    let elapsedMs = 0;
    let estimated = false;
    let hasAny = false;
    for (const ev of detail.events) {
      if (ev.type !== 'turn') continue;
      hasAny = true;
      elapsedMs += ev.durationMs || 0;
      if (ev.usage) {
        input += ev.usage.inputTokens ?? 0;
        output += ev.usage.outputTokens ?? 0;
        costUsd += ev.usage.costUsd ?? 0;
        if (ev.usage.estimated) estimated = true;
      }
    }
    if (!hasAny) return undefined;
    return { input, output, estimated, costUsd, elapsedMs };
  }, [detail.events]);

  const onDrop = (e: DragEvent): void => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth.current = 0;
    setDragging(false);
    const paths = [...e.dataTransfer.files].map((f) => api().pathForFile(f)).filter(Boolean);
    void addPaths(paths);
  };

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={(e) => { if (hasFiles(e)) { depth.current++; setDragging(true); } }}
      onDragOver={(e) => { if (hasFiles(e)) e.preventDefault(); }}
      onDragLeave={(e) => { if (hasFiles(e) && --depth.current <= 0) { depth.current = 0; setDragging(false); } }}
      onDrop={onDrop}
    >
      <Participants detail={detail} providers={p.providers} compact={p.compact} onOpenConnections={p.onOpenConnections} />
      <div className="flex min-h-0 flex-1">
        <Room
          detail={detail}
          onOpenSummary={p.onOpenSummary}
          liveStreams={p.liveStreams}
          editLastSignal={editLastSignal}
          onReload={p.onReload}
        />
        {p.split && (
          <div className="flex w-[45%] min-w-[300px] max-w-[60%] shrink-0 flex-col border-l border-line bg-bg-1">
            <WebPanel meetingId={detail.meeting.id} split onToggleSplit={p.onToggleSplit} />
          </div>
        )}
      </div>
      <Composer
        key={detail.meeting.id}
        meeting={detail.meeting}
        run={detail.run}
        sendOnEnter={p.sendOnEnter}
        online={p.online}
        activeBranchId={activeBranchId}
        totalUsage={totalUsage}
        onEditLastPrompt={() => setEditLastSignal((n) => n + 1)}
      />
      {p.dockOpen && (
        <Dock
          meetingId={detail.meeting.id} run={detail.run} tab={p.dockTab} onTab={p.onDockTab}
          height={p.dockHeight} onHeight={p.onDockHeight} maxHeight={p.dockMaxHeight}
          split={p.split} onToggleSplit={p.onToggleSplit} onClose={p.onCloseDock}
        />
      )}
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand bg-bg-0/80 text-sm text-brand">
          <Icon name="download" size={28} />
          Solte arquivos, imagens ou pastas para adicionar ao contexto
        </div>
      )}
      {modal}
    </div>
  );
}
