import { useEffect, useRef, useState } from 'react';
import { api, errMsg, run } from '../lib/api';
import { useMesaEvent } from '../lib/hooks';
import { useOverlayCount } from '../lib/overlay';
import { toast } from '../lib/toast';
import type { WebState } from '../lib/types';
import { Icon } from './Icon';
import { Button, IconButton, Toggle, inputCls } from './ui';

/** Mantém a view nativa do Electron sobre o placeholder; null quando oculta. */
function useNativeBounds(ref: React.RefObject<HTMLDivElement | null>, visible: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !visible) { void api().web.setBounds(null); return; }
    let last = '';
    const push = (): void => {
      const r = el.getBoundingClientRect();
      const b = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      const k = `${b.x},${b.y},${b.width},${b.height}`;
      if (k === last) return;
      last = k;
      void api().web.setBounds(b.width > 0 && b.height > 0 ? b : null);
    };
    push();
    const ro = new ResizeObserver(push);
    ro.observe(el);
    ro.observe(document.body);
    window.addEventListener('resize', push);
    window.addEventListener('scroll', push, true);
    const poll = setInterval(push, 250);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', push);
      window.removeEventListener('scroll', push, true);
      clearInterval(poll);
      void api().web.setBounds(null);
    };
  }, [ref, visible]);
}

interface Props { meetingId: string; split: boolean; onToggleSplit: () => void }

export function WebPanel({ meetingId, split, onToggleSplit }: Props) {
  const [state, setState] = useState<WebState>({ tabs: [], active: 0 });
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [sync, setSync] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const overlays = useOverlayCount();

  useEffect(() => {
    let alive = true;
    api().web.open().then((s) => { if (alive) setState(s); }).catch((e) => toast.error(errMsg(e)));
    return () => { alive = false; };
  }, []);
  useMesaEvent('web:state', setState);
  useEffect(() => { void api().web.syncActive(meetingId, sync); }, [meetingId, sync]);

  const tab = state.tabs.find((t) => t.id === state.active);
  useEffect(() => { if (!editing) setAddress(tab?.url ?? ''); }, [tab?.url, tab?.id, editing]);
  useNativeBounds(placeholder, overlays === 0);

  const go = async (): Promise<void> => {
    if (!address.trim()) return;
    setEditing(false);
    try { await api().web.navigate(address.trim()); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-line px-2 py-1">
        {state.tabs.map((t) => (
          <div key={t.id} className={`group flex max-w-[11rem] shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs ${t.id === state.active ? 'border-line bg-bg-3' : 'border-transparent text-ink-dim hover:bg-bg-2'}`}>
            <button type="button" className="min-w-0 truncate" onClick={() => void api().web.activate(t.id)} title={t.url}>{t.loading ? 'Carregando...' : t.title || t.url || 'Nova aba'}</button>
            <button type="button" aria-label="Fechar aba" className="text-ink-faint hover:text-ink" onClick={() => void api().web.closeTab(t.id)}><Icon name="x" size={11} /></button>
          </div>
        ))}
        <IconButton icon="plus" label="Nova aba" onClick={() => void api().web.newTab()} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-2 py-1">
        <IconButton icon="back" label="Voltar" disabled={!tab?.canBack} onClick={() => void api().web.back()} />
        <IconButton icon="forward" label="Avançar" disabled={!tab?.canForward} onClick={() => void api().web.forward()} />
        <IconButton icon="reload" label="Recarregar" onClick={() => void api().web.reload()} />
        <input
          className={`${inputCls} !w-auto min-w-[10rem] flex-1 !py-1 !text-xs`} placeholder="Endereço ou termo de busca" value={address}
          onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void go(); if (e.key === 'Escape') { setEditing(false); (e.target as HTMLInputElement).blur(); } }}
        />
        <Button size="sm" onClick={() => void run(api().web.sendPage(meetingId), 'Página enviada à mesa.')}>Enviar página à mesa</Button>
        <Button size="sm" onClick={() => void run(api().web.sendSelection(meetingId), 'Seleção enviada à mesa.')}>Enviar seleção</Button>
        <label className="flex items-center gap-1.5 text-xs text-ink-dim"><Toggle checked={sync} onChange={setSync} label="Sincronizar aba ativa" /> Sincronizar aba ativa</label>
        <Button size="sm" icon="split" onClick={onToggleSplit}>{split ? 'Voltar ao dock' : 'Expandir lado a lado (Split View)'}</Button>
      </div>
      <div ref={placeholder} className="min-h-0 flex-1 bg-bg-0" aria-label="Área do navegador" />
    </div>
  );
}
