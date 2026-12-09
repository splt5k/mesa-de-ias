import type { ReactNode } from 'react';
import { useOverlay } from '../lib/overlay';

export function Drawer({ open, side, onClose, children, width = 300 }: { open: boolean; side: 'left' | 'right'; onClose: () => void; children: ReactNode; width?: number }) {
  useOverlay(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex bg-black/50" style={{ justifyContent: side === 'left' ? 'flex-start' : 'flex-end' }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="h-full max-w-[92vw] bg-bg-1 shadow-2xl shadow-black/60" style={{ width }}>{children}</div>
    </div>
  );
}
