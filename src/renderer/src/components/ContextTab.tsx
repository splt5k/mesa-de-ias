import { useEffect, useMemo, useState } from 'react';
import { api, errMsg, run, safe } from '../lib/api';
import { useMesaEvent } from '../lib/hooks';
import { fmtBytes, fmtNum } from '../lib/format';
import { toast } from '../lib/toast';
import type { ContextItem, MeetingDetail, SshStatus, Turn } from '../lib/types';
import { useAddPaths } from './FolderTreeModal';
import { Icon, type IconName } from './Icon';
import { ImageThumb, TextItemModal } from './ItemViews';
import { Badge, Button, Empty, IconButton, SectionTitle, inputCls } from './ui';

const KIND_ICON: Record<ContextItem['kind'], IconName> = { arquivo: 'file', imagem: 'image', texto: 'text' };
const SENT_TONE = { enviado: 'ok', truncado: 'warn', nao_enviado: 'bad' } as const;
const SENT_LABEL = { enviado: 'enviado', truncado: 'truncado', nao_enviado: 'não enviado' } as const;

export function ContextTab({ detail, onOpenSsh }: { detail: MeetingDetail; onOpenSsh: () => void }) {
  const { meeting, context, events } = detail;
  const { addPaths, modal } = useAddPaths(meeting.id);
  const [viewing, setViewing] = useState<ContextItem | null>(null);
  const [ssh, setSsh] = useState<SshStatus | null>(null);
  const [wsPath, setWsPath] = useState(meeting.workspaceRoot);
  const [wsFiles, setWsFiles] = useState<string[] | null>(null);

  useEffect(() => { setWsPath(meeting.workspaceRoot); setWsFiles(null); }, [meeting.id, meeting.workspaceRoot]);
  useEffect(() => {
    let alive = true;
    api().sshStatus(meeting.id).then((s) => { if (alive) setSsh(s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [meeting.id]);
  useMesaEvent('ssh:status', (p) => { if (p.meetingId === meeting.id) setSsh(p.status); });

  const groups = useMemo(() => {
    const map = new Map<string, ContextItem[]>();
    for (const it of context) map.set(it.group || '', [...(map.get(it.group || '') ?? []), it]);
    return [...map.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])));
  }, [context]);

  const pick = async (kind: 'arquivos' | 'pasta' | 'imagens'): Promise<void> => {
    const paths = await safe(api().pickFiles(kind), []);
    await addPaths(paths);
  };

  const manifest = useMemo(() => {
    const last = events.reduce((m, e) => Math.max(m, e.cycle), 0);
    const byLabel = new Map<string, Turn>();
    for (const e of events) {
      if (e.type !== 'turn' || e.cycle !== last) continue;
      const prev = byLabel.get(e.label);
      if (e.sentFiles.length > 0 && (!prev || prev.sentFiles.length === 0)) byLabel.set(e.label, e);
      else if (!prev && e.imageNotice) byLabel.set(e.label, e);
    }
    return { cycle: last, turns: [...byLabel.values()] };
  }, [events]);

  const setIncluded = async (it: ContextItem, v: boolean): Promise<void> => { await run(api().setItemIncluded(meeting.id, it.id, v)); };
  const remove = async (it: ContextItem): Promise<void> => { await run(api().removeItem(meeting.id, it.id)); };

  const applyWorkspace = async (folder: string): Promise<void> => {
    const r = await run(api().setWorkspace(meeting.id, folder), 'Workspace definido.');
    if (r.ok) setWsFiles(null);
  };
  const chooseWorkspace = async (): Promise<void> => {
    const [folder] = await safe(api().pickFiles('pasta'), []);
    if (folder) { setWsPath(folder); await applyWorkspace(folder); }
  };
  const listWs = async (): Promise<void> => {
    try { setWsFiles(await api().listWorkspace(meeting.id)); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon="file" onClick={() => void pick('arquivos')}>Arquivos</Button>
        <Button size="sm" icon="folder" onClick={() => void pick('pasta')}>Pasta</Button>
        <Button size="sm" icon="image" onClick={() => void pick('imagens')}>Imagens</Button>
      </div>

      <SectionTitle right={<span className="text-[11px] text-ink-faint">{context.filter((c) => c.included).length}/{context.length} incluídos</span>}>Itens de contexto</SectionTitle>
      {context.length === 0 && <Empty>Nenhum item. Arraste arquivos para a sala ou use os botões acima.</Empty>}
      <div className="space-y-2">
        {groups.map(([group, items]) => (
          <div key={group} className="rounded-md border border-line">
            <div className="flex items-center gap-2 border-b border-line bg-bg-2 px-2.5 py-1 text-[11px] text-ink-dim">
              <Icon name="folder" size={12} /> <span className="truncate font-mono" title={group}>{group || 'Avulsos'}</span>
            </div>
            <ul>
              {items.map((it) => (
                <li key={it.id} className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-bg-2">
                  <input type="checkbox" checked={it.included} disabled={!it.supported} onChange={(e) => void setIncluded(it, e.target.checked)} aria-label={`Incluir ${it.name}`} />
                  {it.kind === 'imagem' ? <ImageThumb meetingId={meeting.id} item={it} size={32} /> : <Icon name={KIND_ICON[it.kind]} size={15} className="shrink-0 text-ink-dim" />}
                  <div className="min-w-0 flex-1">
                    <button type="button" className="block max-w-full truncate text-left text-xs hover:underline" disabled={it.kind === 'imagem'} onClick={() => setViewing(it)} title={it.origPath || it.name}>{it.name}</button>
                    <div className="truncate text-[11px] text-ink-faint">
                      {it.kind === 'texto' ? `${fmtNum(it.chars)} caracteres` : fmtBytes(it.bytes)}{it.note && ` · ${it.note}`}
                    </div>
                  </div>
                  {!it.supported && <Badge tone="bad">não suportado</Badge>}
                  {it.kind !== 'imagem' && <IconButton icon={it.kind === 'texto' ? 'edit' : 'eye'} label={it.kind === 'texto' ? 'Ler / editar' : 'Ler'} onClick={() => setViewing(it)} />}
                  <IconButton icon="trash" label="Remover do contexto" onClick={() => void remove(it)} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <SectionTitle>Workspace local / rede (UNC)</SectionTitle>
      <div className="flex gap-2">
        <input className={inputCls} value={wsPath} onChange={(e) => setWsPath(e.target.value)} placeholder="C:\projeto  ou  \\servidor\pasta" />
        <Button size="sm" onClick={() => void chooseWorkspace()}>Escolher</Button>
      </div>
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="primary" disabled={!wsPath.trim() || wsPath === meeting.workspaceRoot} onClick={() => void applyWorkspace(wsPath.trim())}>Definir</Button>
        <Button size="sm" disabled={!meeting.workspaceRoot} onClick={() => void listWs()}>Listar arquivos</Button>
      </div>
      {meeting.workspaceRoot && <p className="mt-1.5 break-all font-mono text-[11px] text-ink-faint">Atual: {meeting.workspaceRoot}</p>}
      {wsFiles && (
        <pre className="mt-2 max-h-40 overflow-auto rounded-md border border-line bg-bg-0 p-2 font-mono text-[11px] leading-relaxed">
          {wsFiles.length === 0 ? '(vazio)' : wsFiles.slice(0, 500).join('\n') + (wsFiles.length > 500 ? `\n… +${wsFiles.length - 500}` : '')}
        </pre>
      )}

      <SectionTitle>Conexão SSH</SectionTitle>
      <div className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-xs">
        <span className={`h-2 w-2 rounded-full ${ssh?.connected ? 'bg-ok' : 'bg-ink-faint'}`} />
        <span className="min-w-0 flex-1 truncate">{ssh?.connected ? `${ssh.username}@${ssh.host}` : 'Desconectado'}</span>
        <Button size="sm" onClick={onOpenSsh}>Abrir terminal SSH</Button>
      </div>

      <SectionTitle>Manifesto de envio {manifest.cycle > 0 && <span className="normal-case text-ink-faint">(ciclo {manifest.cycle})</span>}</SectionTitle>
      {manifest.turns.length === 0 ? <Empty>O manifesto por participante aparece após o envio do contexto.</Empty> : (
        <div className="space-y-2">
          {manifest.turns.map((t) => (
            <div key={t.id} className="rounded-md border border-line">
              <div className="border-b border-line bg-bg-2 px-2.5 py-1 text-[11px] text-ink-dim">{t.label} · {t.provider}</div>
              <ul className="px-2.5 py-1">
                {t.sentFiles.map((f) => (
                  <li key={f.itemId} className="flex items-center gap-2 py-0.5 text-xs">
                    <span className="min-w-0 flex-1 truncate" title={f.note}>{f.name}</span>
                    <Badge tone={SENT_TONE[f.status]}>{SENT_LABEL[f.status]}</Badge>
                  </li>
                ))}
                {t.sentFiles.length === 0 && <li className="py-0.5 text-xs text-ink-faint">Nenhum arquivo enviado.</li>}
              </ul>
              {t.imageNotice && <p className="border-t border-line px-2.5 py-1.5 text-[11px] text-warn">{t.imageNotice}</p>}
            </div>
          ))}
        </div>
      )}

      {viewing && <TextItemModal meetingId={meeting.id} item={viewing} editable={viewing.kind === 'texto'} onClose={() => setViewing(null)} />}
      {modal}
    </div>
  );
}
