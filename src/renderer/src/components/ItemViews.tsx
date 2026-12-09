import { useEffect, useState } from 'react';
import { api, errMsg, run } from '../lib/api';
import { fmtNum, countLines } from '../lib/format';
import { toast } from '../lib/toast';
import type { ContextItem } from '../lib/types';
import { Lightbox, Modal } from './Modal';
import { Button, inputCls } from './ui';

const imageCache = new Map<string, string>();

export function useImageUrl(meetingId: string, itemId: string): string {
  const key = `${meetingId}/${itemId}`;
  const [url, setUrl] = useState(imageCache.get(key) ?? '');
  useEffect(() => {
    if (imageCache.has(key)) { setUrl(imageCache.get(key) ?? ''); return; }
    let alive = true;
    api().getImageDataUrl(meetingId, itemId).then((u) => {
      imageCache.set(key, u);
      if (alive) setUrl(u);
    }).catch((e) => toast.error(errMsg(e)));
    return () => { alive = false; };
  }, [key, meetingId, itemId]);
  return url;
}

export function ImageThumb({ meetingId, item, size = 44, onRemove }: { meetingId: string; item: Pick<ContextItem, 'id' | 'name'>; size?: number; onRemove?: () => void }) {
  const url = useImageUrl(meetingId, item.id);
  const [big, setBig] = useState(false);
  return (
    <>
      <div className="group relative shrink-0" style={{ width: size, height: size }}>
        <button type="button" className="h-full w-full overflow-hidden rounded border border-line bg-bg-0" onClick={() => url && setBig(true)} title={`Ampliar ${item.name}`}>
          {url && <img src={url} alt={item.name} className="h-full w-full object-cover" />}
        </button>
        {onRemove && (
          <button type="button" aria-label={`Remover ${item.name}`} onClick={onRemove}
            className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-line bg-bg-3 text-[10px] leading-none text-ink hover:bg-bad">×</button>
        )}
      </div>
      {big && <Lightbox src={url} title={item.name} onClose={() => setBig(false)} />}
    </>
  );
}

export function TextItemModal({ meetingId, item, editable, onClose }: { meetingId: string; item: Pick<ContextItem, 'id' | 'name'>; editable: boolean; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api().readItemText(meetingId, item.id).then((t) => { if (alive) setText(t); }).catch((e) => { toast.error(errMsg(e)); onClose(); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, item.id]);

  const save = async (): Promise<void> => {
    if (text === null) return;
    setSaving(true);
    const r = await run(api().updateItemText(meetingId, item.id, text), 'Texto atualizado.');
    setSaving(false);
    if (r.ok) onClose();
  };

  return (
    <Modal
      title={item.name} size="lg" onClose={onClose}
      footer={
        <>
          {text !== null && <span className="mr-auto self-center text-xs text-ink-dim">{fmtNum(text.length)} caracteres / {fmtNum(countLines(text))} linhas</span>}
          <Button onClick={onClose}>{editable ? 'Cancelar' : 'Fechar'}</Button>
          {editable && <Button variant="primary" busy={saving} disabled={text === null} onClick={() => void save()}>Salvar alterações</Button>}
        </>
      }
    >
      {text === null ? <p className="text-sm text-ink-dim">Carregando...</p> : (
        <textarea className={`${inputCls} h-[55vh] resize-none font-mono text-xs leading-relaxed`} value={text} readOnly={!editable} onChange={(e) => setText(e.target.value)} />
      )}
    </Modal>
  );
}
