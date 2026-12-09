import { useState, type ReactNode } from 'react';
import { useOverlay } from '../lib/overlay';
import { Icon } from './Icon';
import { IconButton } from './ui';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

const SIZE = { sm: 'max-w-md', md: 'max-w-2xl', lg: 'max-w-4xl' } as const;

export function Modal({ title, onClose, children, footer, size = 'md' }: ModalProps) {
  useOverlay(true, onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`flex max-h-full w-full flex-col rounded-lg border border-line bg-bg-1 shadow-2xl shadow-black/50 ${SIZE[size]}`}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          <IconButton icon="x" label="Fechar" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Lightbox({ src, title, onClose }: { src: string; title?: string; onClose: () => void }) {
  useOverlay(true, onClose);
  const [scale, setScale] = useState(1);
  const clamp = (n: number): number => Math.min(6, Math.max(1, n));
  return (
    <div className="fixed inset-0 z-[65] flex flex-col bg-black/85" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <span className="truncate text-sm text-ink-dim">{title}</span>
        <div className="flex items-center gap-1">
          <IconButton icon="zoomOut" label="Reduzir" onClick={() => setScale((s) => clamp(s - 0.5))} />
          <button type="button" className="w-14 text-center text-xs text-ink-dim hover:text-ink" onClick={() => setScale(1)} title="Tamanho ajustado">{Math.round(scale * 100)}%</button>
          <IconButton icon="zoomIn" label="Ampliar" onClick={() => setScale((s) => clamp(s + 0.5))} />
          <IconButton icon="x" label="Fechar" onClick={onClose} />
        </div>
      </div>
      <div
        className="flex min-h-0 flex-1 overflow-auto p-4"
        onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        onWheel={(e) => { if (e.ctrlKey || e.deltaY !== 0) setScale((s) => clamp(s + (e.deltaY < 0 ? 0.25 : -0.25))); }}
      >
        <img
          src={src} alt={title ?? 'Imagem'} draggable={false}
          onDoubleClick={() => setScale((s) => (s > 1 ? 1 : 2))}
          className="m-auto select-none rounded"
          style={scale === 1 ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } : { width: `${scale * 100}%`, maxWidth: 'none' }}
        />
      </div>
    </div>
  );
}

export function ConfirmModal({ title, children, confirmLabel, danger, onConfirm, onClose, busy }: {
  title: string; children: ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Modal
      title={title} onClose={onClose} size="sm"
      footer={
        <>
          <button type="button" className="rounded-md border border-line bg-bg-3 px-3 py-1.5 text-sm hover:bg-bg-4" onClick={onClose}>Cancelar</button>
          <button
            type="button" disabled={busy}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-white ${danger ? 'bg-bad/80 hover:bg-bad' : 'bg-brand-strong hover:bg-brand'}`}
            onClick={onConfirm}
          >
            {danger && <Icon name="alert" size={14} />}{confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-sm leading-relaxed text-ink-dim">{children}</div>
    </Modal>
  );
}
