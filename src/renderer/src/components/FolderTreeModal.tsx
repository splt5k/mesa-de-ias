import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, errMsg, run } from '../lib/api';
import { fmtBytes } from '../lib/format';
import { toast } from '../lib/toast';
import type { ScanEntry, ScanResult } from '../lib/types';
import { Icon, Spinner } from './Icon';
import { Modal } from './Modal';
import { Badge, Button } from './ui';

function FolderTreeModal({ meetingId, folder, onClose, onDone }: { meetingId: string; folder: string; onClose: () => void; onDone: () => void }) {
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let alive = true;
    api().scanFolder(meetingId, folder).then((r) => {
      if (!alive) return;
      setScan(r);
      setSelected(new Set(r.entries.filter((e) => e.supported && !e.tooLarge).map((e) => e.relPath)));
    }).catch((e) => { toast.error(errMsg(e)); closeRef.current(); });
    return () => { alive = false; };
  }, [meetingId, folder]);

  // agrupa por diretório
  const groups = useMemo(() => {
    const map = new Map<string, ScanEntry[]>();
    for (const e of scan?.entries ?? []) {
      const i = Math.max(e.relPath.lastIndexOf('/'), e.relPath.lastIndexOf('\\'));
      const dir = i >= 0 ? e.relPath.slice(0, i) : '.';
      map.set(dir, [...(map.get(dir) ?? []), e]);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [scan]);

  const toggle = (paths: string[], on: boolean): void => {
    setSelected((s) => {
      const n = new Set(s);
      paths.forEach((p) => (on ? n.add(p) : n.delete(p)));
      return n;
    });
  };

  const confirm = async (): Promise<void> => {
    setSaving(true);
    const r = await run(api().addFolderSelection(meetingId, folder, [...selected]));
    setSaving(false);
    if (r.ok) {
      toast.ok(`${r.data?.added ?? selected.size} arquivo(s) adicionados ao contexto.`);
      onDone();
    }
  };

  const total = scan?.entries.length ?? 0;
  const selectable = (e: ScanEntry): boolean => e.supported && !e.tooLarge;

  return (
    <Modal
      title="Selecionar arquivos da pasta" size="lg" onClose={onClose}
      footer={
        <>
          <span className="mr-auto self-center text-xs text-ink-dim">{selected.size} de {total} selecionados</span>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" busy={saving} disabled={selected.size === 0} onClick={() => void confirm()}>Adicionar selecionados</Button>
        </>
      }
    >
      <p className="mb-3 break-all font-mono text-xs text-ink-dim">{folder}</p>
      {!scan ? (
        <div className="flex items-center gap-2 text-sm text-ink-dim"><Spinner /> Examinando pasta...</div>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-2">
            <Button size="sm" onClick={() => toggle(scan.entries.filter(selectable).map((e) => e.relPath), true)}>Marcar suportados</Button>
            <Button size="sm" onClick={() => setSelected(new Set())}>Limpar</Button>
          </div>
          {scan.skippedDirs.length > 0 && (
            <p className="text-xs text-ink-faint">Pastas ignoradas: {scan.skippedDirs.join(', ')}</p>
          )}
          {groups.map(([dir, entries]) => {
            const ok = entries.filter(selectable).map((e) => e.relPath);
            const all = ok.length > 0 && ok.every((p) => selected.has(p));
            return (
              <div key={dir} className="rounded-md border border-line">
                <label className="flex items-center gap-2 border-b border-line bg-bg-2 px-3 py-1.5 text-xs font-medium">
                  <input type="checkbox" checked={all} disabled={ok.length === 0} onChange={(e) => toggle(ok, e.target.checked)} />
                  <Icon name="folder" size={14} className="text-ink-dim" /> <span className="font-mono">{dir}</span>
                </label>
                <ul>
                  {entries.map((e) => (
                    <li key={e.relPath}>
                      <label className={`flex items-center gap-2 px-3 py-1 text-xs hover:bg-bg-2 ${selectable(e) ? '' : 'opacity-60'}`}>
                        <input type="checkbox" checked={selected.has(e.relPath)} disabled={!selectable(e)} onChange={(ev) => toggle([e.relPath], ev.target.checked)} />
                        <span className="min-w-0 flex-1 truncate font-mono">{e.name}</span>
                        {e.tooLarge && <Badge tone="warn">grande demais</Badge>}
                        {!e.supported && <Badge tone="bad" title={e.note}>não suportado</Badge>}
                        {e.note && e.supported && <span className="truncate text-ink-faint">{e.note}</span>}
                        <span className="text-ink-faint">{fmtBytes(e.bytes)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {total === 0 && <p className="text-sm text-ink-dim">Nenhum arquivo encontrado.</p>}
        </div>
      )}
    </Modal>
  );
}

/** Hook: adiciona caminhos e abre a árvore de seleção para cada pasta pendente. */
export function useAddPaths(meetingId: string): { addPaths: (paths: string[]) => Promise<void>; modal: ReactNode } {
  const [queue, setQueue] = useState<string[]>([]);

  const addPaths = async (paths: string[]): Promise<void> => {
    if (paths.length === 0) return;
    const r = await run(api().addPaths(meetingId, paths));
    if (!r.ok || !r.data) return;
    if (r.data.added > 0) toast.ok(`${r.data.added} item(ns) adicionados ao contexto.`);
    if (r.data.pendingFolders.length > 0) setQueue((q) => [...q, ...r.data!.pendingFolders]);
  };

  const modal = queue.length > 0 ? (
    <FolderTreeModal
      key={queue[0]} meetingId={meetingId} folder={queue[0]}
      onClose={() => setQueue((q) => q.slice(1))} onDone={() => setQueue((q) => q.slice(1))}
    />
  ) : null;
  return { addPaths, modal };
}
