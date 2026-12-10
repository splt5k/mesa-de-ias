import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { api, errMsg, run, safe } from '../lib/api';
import { countLines, fmtNum } from '../lib/format';
import { toast } from '../lib/toast';
import type { CycleMode, Meeting, RunSnapshot } from '../lib/types';
import { useAddPaths } from './FolderTreeModal';
import { Icon } from './Icon';
import { ImageThumb, TextItemModal } from './ItemViews';
import { Button, IconButton } from './ui';

const BIG_CHARS = 1500;
const BIG_LINES = 25;
const MAX_H = 220;

interface Staged { id: string; kind: 'imagem' | 'texto'; name: string; chars: number; lines: number }

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^;]*;base64,/, ''));
    r.onerror = () => reject(new Error('Falha ao ler a imagem colada.'));
    r.readAsDataURL(blob);
  });
}

interface Props { meeting: Meeting; run: RunSnapshot; sendOnEnter: boolean; online: boolean }

export function Composer({ meeting, run: runState, sendOnEnter, online }: Props) {
  const [text, setText] = useState(meeting.draft);
  const [mode, setMode] = useState<CycleMode>('rapido');
  const [staged, setStaged] = useState<Staged[]>([]);
  const [viewing, setViewing] = useState<Staged | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const saved = useRef(meeting.draft);
  const latest = useRef(text);
  latest.current = text;
  const { addPaths, modal } = useAddPaths(meeting.id);

  const active = runState.running || runState.paused;

  // autosave de rascunho (debounce) + flush ao trocar de reunião/desmontar
  useEffect(() => {
    if (text === saved.current) return;
    const t = setTimeout(() => {
      saved.current = text;
      api().updateMeeting(meeting.id, { draft: text }).catch(() => undefined);
    }, 700);
    return () => clearTimeout(t);
  }, [text, meeting.id]);
  useEffect(() => () => {
    if (latest.current !== saved.current) api().updateMeeting(meeting.id, { draft: latest.current }).catch(() => undefined);
  }, [meeting.id]);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_H)}px`;
  }, [text]);

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = [...e.clipboardData.items];
    const img = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (img) {
      const file = img.getAsFile();
      if (file) {
        e.preventDefault();
        void (async () => {
          try {
            const data = await toBase64(file);
            const name = `captura-${new Date().toISOString().replace(/[:.]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
            const r = await run(api().addPasted(meeting.id, { kind: 'imagem', name, data, mime: file.type }));
            if (r.ok && r.data) setStaged((s) => [...s, { id: r.data!.id, kind: 'imagem', name: r.data!.name || name, chars: 0, lines: 0 }]);
          } catch (ex) { toast.error(errMsg(ex)); }
        })();
      }
      return;
    }
    const pasted = e.clipboardData.getData('text/plain');
    if (pasted.length > BIG_CHARS || countLines(pasted) > BIG_LINES) {
      e.preventDefault();
      void (async () => {
        const n = staged.filter((s) => s.kind === 'texto').length + 1;
        const r = await run(api().addPasted(meeting.id, { kind: 'texto', name: `Texto colado ${n}`, data: pasted }));
        if (r.ok && r.data) setStaged((s) => [...s, { id: r.data!.id, kind: 'texto', name: r.data!.name, chars: pasted.length, lines: countLines(pasted) }]);
      })();
    }
  };

  const unstage = async (s: Staged): Promise<void> => {
    const r = await run(api().removeItem(meeting.id, s.id));
    if (r.ok) setStaged((x) => x.filter((i) => i.id !== s.id));
  };

  const pick = async (kind: 'arquivos' | 'pasta' | 'imagens'): Promise<void> => {
    await addPaths(await safe(api().pickFiles(kind), []));
  };

  const pickProject = async (): Promise<void> => {
    const folders = await safe(api().pickFiles('pasta'), []);
    if (folders[0]) await run(api().setWorkspace(meeting.id, folders[0]), 'Projeto vinculado.');
  };

  const clearProject = async (): Promise<void> => {
    await run(api().setWorkspace(meeting.id, ''), 'Projeto desvinculado.');
  };

  const projectName = meeting.workspaceRoot ? meeting.workspaceRoot.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || meeting.workspaceRoot : '';

  const canStart = !active;
  const label = active ? 'Enviar diretriz' : mode === 'rapido' ? 'Enviar' : 'Iniciar debate';

  const submit = async (): Promise<void> => {
    const t = text.trim();
    if (!t) { toast.info(active ? 'Escreva a diretriz.' : 'Escreva sua mensagem.'); return; }
    if (!online) { toast.error('Sem rede: a reunião está em modo leitura.'); return; }
    setBusy(true);
    const r = await run(active ? api().sendDirective(meeting.id, t) : api().startCycle(meeting.id, t, mode));
    setBusy(false);
    if (r.ok) { setText(''); setStaged([]); }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (sendOnEnter || e.ctrlKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="bg-bg-0 px-4 pb-4 pt-2">
      <div className="mx-auto w-full max-w-[820px]">
        {staged.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {staged.map((s) => s.kind === 'imagem' ? (
              <ImageThumb key={s.id} meetingId={meeting.id} item={s} size={52} onRemove={() => void unstage(s)} />
            ) : (
              <div key={s.id} className="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-1 pl-2.5 pr-1 text-xs">
                <Icon name="text" size={13} className="text-ink-dim" />
                <span>Texto colado • {fmtNum(s.chars)} chars / {fmtNum(s.lines)} linhas</span>
                <IconButton icon="eye" label="Ver / editar" size={13} onClick={() => setViewing(s)} />
                <IconButton icon="x" label="Remover" size={13} onClick={() => void unstage(s)} />
              </div>
            ))}
          </div>
        )}

        <div className="mx-2 flex items-center gap-2 rounded-t-2xl border border-b-0 border-line/80 bg-bg-1/90 px-3 py-1.5 text-xs text-ink-dim">
          <button
            type="button"
            onClick={() => void pickProject()}
            className="flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 transition-colors hover:bg-bg-3 hover:text-ink"
            title={meeting.workspaceRoot || 'Vincular esta conversa a uma pasta de projeto'}
          >
            <Icon name="folder" size={13} className={projectName ? 'text-brand' : 'text-ink-faint'} />
            <span className={projectName ? 'font-medium text-ink' : ''}>{projectName || 'Escolher projeto'}</span>
          </button>
          {projectName && (
            <button type="button" onClick={() => void clearProject()} className="rounded p-0.5 text-ink-faint hover:bg-bg-3 hover:text-ink" title="Remover pasta do projeto">
              <Icon name="x" size={11} />
            </button>
          )}
        </div>

        <div className="rounded-2xl border border-line bg-bg-2 shadow-lg shadow-black/20 focus-within:border-brand">
          <textarea
            ref={area} value={text} rows={1} onChange={(e) => setText(e.target.value)} onPaste={onPaste} onKeyDown={onKey}
            aria-label="Mensagem para a mesa"
            placeholder={active ? 'Diretriz para a mesa...' : mode === 'rapido' ? 'Peça qualquer coisa...' : 'Descreva o problema para as IAs debaterem...'}
            className="block max-h-[220px] w-full resize-none overflow-y-auto bg-transparent px-4 py-3 text-sm leading-relaxed placeholder:text-ink-faint focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2 pt-1">
            <IconButton icon="image" label="Anexar imagem" onClick={() => void pick('imagens')} />
            <IconButton icon="paperclip" label="Anexar arquivo(s)" onClick={() => void pick('arquivos')} />
            <IconButton icon="folder" label="Adicionar pasta ao contexto" onClick={() => void pick('pasta')} />
            {!active && (
              <div className="ml-1 inline-flex rounded-full border border-line bg-bg-1 p-0.5 text-xs" role="group" aria-label="Modo de envio">
                <button
                  type="button"
                  onClick={() => setMode('rapido')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${mode === 'rapido' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
                  title="As IAs respondem em fila (1 turno cada, economiza tokens)"
                >Conversa</button>
                <button
                  type="button"
                  onClick={() => setMode('debate')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${mode === 'debate' ? 'bg-brand text-white' : 'text-ink-dim hover:text-ink'}`}
                  title="Debate completo em rodadas com Advogado do Diabo e relatório"
                >Debate</button>
              </div>
            )}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {runState.running && <span className="flex items-center gap-1.5 text-xs text-brand"><span className="dot-live h-1.5 w-1.5 rounded-full bg-brand" />Respondendo</span>}
              {runState.paused && <span className="text-xs text-warn">Pausado</span>}
              {runState.running && <Button size="sm" icon="pause" className="!rounded-full" onClick={() => void run(api().pause(meeting.id))}>Pausar</Button>}
              {runState.paused && <Button size="sm" icon="play" className="!rounded-full" onClick={() => void run(api().resume(meeting.id))}>Retomar</Button>}
              {active && <Button size="sm" variant="danger" icon="stop" className="!rounded-full" onClick={() => void run(api().stop(meeting.id))}>Parar</Button>}
              <Button variant="primary" size="sm" icon={canStart && mode === 'debate' ? 'play' : 'send'} className="!rounded-full !px-3.5" busy={busy} disabled={!online} title={online ? undefined : 'Offline — modo leitura'} onClick={() => void submit()}>{label}</Button>
            </span>
          </div>
        </div>
      </div>
      {viewing && <TextItemModal meetingId={meeting.id} item={viewing} editable onClose={() => setViewing(null)} />}
      {modal}
    </div>
  );
}
