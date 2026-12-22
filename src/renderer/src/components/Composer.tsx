import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { api, errMsg, run, safe } from '../lib/api';
import { useRealtimeDictation } from '../lib/dictation';
import { countLines, fmtDuration, fmtNum } from '../lib/format';
import { toast } from '../lib/toast';
import type { CycleMode, Meeting, Playbook, RunSnapshot } from '../lib/types';
import { useAddPaths } from './FolderTreeModal';
import { Icon } from './Icon';
import { ImageThumb, TextItemModal } from './ItemViews';
import { Button, IconButton } from './ui';

const BIG_CHARS = 6000;
const BIG_LINES = 80;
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

function fmtTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace('.', ',')}k`;
  return String(Math.round(n));
}

const MODE_OPTIONS: { id: CycleMode; label: string; tip: string }[] = [
  { id: 'rapido', label: 'Rapido', tip: 'Resposta direta em 1 turno por IA (economiza tokens)' },
  { id: 'duplo', label: 'Duplo', tip: 'Analise rapida com revisao cruzada quando houver risco' },
  { id: 'debate', label: 'Mesa', tip: 'Debate completo em rodadas com Advogado do Diabo e relatorio' }
];

interface Props {
  meeting: Meeting;
  run: RunSnapshot;
  sendOnEnter: boolean;
  online: boolean;
  onEditLastPrompt?: () => void;
  activeBranchId?: string;
  totalUsage?: { input: number; output: number; estimated: boolean; costUsd?: number; elapsedMs?: number };
}

export function Composer({ meeting, run: runState, sendOnEnter, online, onEditLastPrompt, activeBranchId, totalUsage }: Props) {
  const [text, setText] = useState(meeting.draft);
  const [mode, setMode] = useState<CycleMode>('rapido');
  const [staged, setStaged] = useState<Staged[]>([]);
  const [viewing, setViewing] = useState<Staged | null>(null);
  const [busy, setBusy] = useState(false);
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [playbooks, setPlaybooks] = useState<Playbook[] | null>(null);
  const [playbooksLoading, setPlaybooksLoading] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const saved = useRef(meeting.draft);
  const latest = useRef(text);
  latest.current = text;
  const { addPaths, modal } = useAddPaths(meeting.id);

  const dictation = useRealtimeDictation({
    value: text,
    onChange: setText,
    textareaRef: area,
    lang: 'pt-BR'
  });

  const active = runState.running || runState.paused || runState.state === 'stopping';
  const isStopping = runState.state === 'stopping';

  // Atalho global Alt+V para alternar ditado em tempo real
  useEffect(() => {
    const onAltV = (e: globalThis.KeyboardEvent): void => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        dictation.toggle();
      }
    };
    window.addEventListener('keydown', onAltV);
    return () => window.removeEventListener('keydown', onAltV);
  }, [dictation.toggle]);

  // Fechar popover de playbooks ao clicar fora
  useEffect(() => {
    if (!playbooksOpen) return;
    const onDocClick = (e: MouseEvent): void => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPlaybooksOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [playbooksOpen]);

  // autosave de rascunho (debounce) + flush ao trocar de reuniao/desmontar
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

  const openPlaybooks = async (): Promise<void> => {
    if (playbooksOpen) { setPlaybooksOpen(false); return; }
    setPlaybooksOpen(true);
    if (playbooks !== null) return;
    setPlaybooksLoading(true);
    const list = await safe(api().listPlaybooks(), []);
    setPlaybooks(list);
    setPlaybooksLoading(false);
  };

  const applyPlaybook = (p: Playbook): void => {
    dictation.notifyUserEdit(p.prompt);
    setText(p.prompt);
    setPlaybooksOpen(false);
    setTimeout(() => area.current?.focus(), 0);
  };

  const projectName = meeting.workspaceRoot ? meeting.workspaceRoot.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || meeting.workspaceRoot : '';
  const stagedTokens = Math.ceil(staged.reduce((sum, s) => sum + s.chars, 0) / 4);
  const modeLabel = MODE_OPTIONS.find((m) => m.id === mode)?.label ?? 'Rapido';
  const totalTok = (totalUsage?.input ?? 0) + (totalUsage?.output ?? 0);

  const submit = async (): Promise<void> => {
    const t = text.trim();
    if (!t) { toast.info(active ? 'Escreva a diretriz.' : 'Escreva sua mensagem.'); return; }
    if (!online) { toast.error('Sem rede: a reunião está em modo leitura.'); return; }
    if (dictation.listening) dictation.stop();
    setBusy(true);
    const r = await run(active ? api().sendDirective(meeting.id, t) : api().startCycle(meeting.id, t, mode));
    setBusy(false);
    if (r.ok) {
      dictation.notifyUserEdit('');
      setText('');
      setStaged([]);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Ctrl+Z permanece 100% nativo - nao interceptar
    if (e.key === 'ArrowUp' && !text.trim() && !active && onEditLastPrompt) {
      e.preventDefault();
      onEditLastPrompt();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !text.trim() && runState.stoppedCanResume && !active) {
      e.preventDefault();
      void run(api().resumeInterrupted(meeting.id));
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (sendOnEnter || e.ctrlKey) {
      e.preventDefault();
      void submit();
    }
  };

  const bp = runState.budgetPaused;
  const bpDiff = bp ? Math.max(1000, bp.estimatedTokens > bp.limitTokens ? bp.estimatedTokens - bp.limitTokens : bp.limitTokens) : 0;

  return (
    <div className="bg-bg-0 px-4 pb-3 pt-1.5">
      <div className="mx-auto w-full max-w-[860px]">
        {/* Banner pos-STOP */}
        {runState.stoppedCanResume && !active && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-1.5 text-xs text-warn">
            <span>Execução interrompida.</span>
            <Button size="sm" variant="secondary" icon="play" onClick={() => void run(api().resumeInterrupted(meeting.id))}>
              Retomar (Enter)
            </Button>
          </div>
        )}

        {/* Banner orcamento atingido */}
        {bp && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-1.5 text-xs text-warn">
            <span>
              Orçamento de tokens atingido ({fmtNum(bp.estimatedTokens)} / {fmtNum(bp.limitTokens)} est.).
            </span>
            <Button size="sm" variant="secondary" onClick={() => void run(api().continueOverBudget(meeting.id))}>
              Continuar (+{fmtNum(bpDiff)} tokens est.)
            </Button>
          </div>
        )}

        {/* Barra de ditado em tempo real */}
        {dictation.listening && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-bad/40 bg-bad/10 px-3 py-1.5 text-xs text-ink">
            <span className="dot-rec h-2 w-2 shrink-0 rounded-full bg-bad" />
            <span className="min-w-0 flex-1">
              <span className="font-medium text-bad">
                Ditando em tempo real ({dictation.engine === 'windows' ? 'Windows Win+H' : 'Navegador'}) - edite qualquer palavra se precisar corrigir
              </span>
              {dictation.interimPreview && (
                <span className="ml-2 italic text-ink-dim">{dictation.interimPreview}</span>
              )}
            </span>
            {dictation.engine !== 'windows' && (
              <Button size="sm" variant="ghost" onClick={() => void dictation.startWindowsDictation()}>
                Win+H
              </Button>
            )}
            <Button size="sm" variant="danger" icon="micOff" onClick={() => dictation.stop()}>
              Parar ditado
            </Button>
          </div>
        )}

        {/* Erro de ditado */}
        {!dictation.listening && dictation.error && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-1.5 text-xs text-warn">
            <span className="min-w-0 flex-1 truncate">{dictation.error}</span>
            <Button size="sm" variant="secondary" onClick={() => void dictation.startWindowsDictation()}>
              Usar Windows Win+H
            </Button>
          </div>
        )}

        {/* Anexos staged + badge de tokens estimados */}
        {staged.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {staged.map((s) => s.kind === 'imagem' ? (
              <ImageThumb key={s.id} meetingId={meeting.id} item={s} size={46} onRemove={() => void unstage(s)} />
            ) : (
              <div key={s.id} className="flex items-center gap-1.5 rounded-lg border border-line/80 bg-bg-2 py-0.5 pl-2 pr-1 text-[11px] text-ink-dim">
                <Icon name="text" size={12} />
                <span>{s.name} ({fmtNum(s.chars)} chars)</span>
                <IconButton icon="eye" label="Ver / editar" size={12} onClick={() => setViewing(s)} />
                <IconButton icon="x" label="Remover" size={12} onClick={() => void unstage(s)} />
              </div>
            ))}
            {stagedTokens > 0 && (
              <span className="rounded border border-line/70 bg-bg-1 px-1.5 py-0.5 text-[11px] text-ink-faint">
                +{fmtTokens(stagedTokens)} tok est.
              </span>
            )}
          </div>
        )}

        {/* Card principal do Composer */}
        <div className="relative rounded-xl border border-line bg-bg-2 shadow-sm transition-colors focus-within:border-brand/80">
          {/* Popover de Playbooks */}
          {playbooksOpen && (
            <div
              ref={popoverRef}
              className="absolute bottom-full left-2 z-20 mb-2 w-80 max-w-[90vw] rounded-xl border border-line bg-bg-1 p-1.5 shadow-xl shadow-black/50"
            >
              <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-ink-faint">
                <span>Playbooks</span>
                <button type="button" onClick={() => setPlaybooksOpen(false)} className="hover:text-ink" aria-label="Fechar playbooks">
                  <Icon name="x" size={12} />
                </button>
              </div>
              {playbooksLoading ? (
                <p className="px-2 py-3 text-center text-xs text-ink-faint">Carregando...</p>
              ) : !playbooks || playbooks.length === 0 ? (
                <p className="px-2 py-3 text-center text-xs text-ink-faint">Nenhum playbook disponível.</p>
              ) : (
                <div className="max-h-64 overflow-y-auto">
                  {playbooks.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPlaybook(p)}
                      className="block w-full rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-bg-3"
                    >
                      <div className="text-xs font-medium text-ink">{p.title}</div>
                      {p.description && <div className="truncate text-[11px] text-ink-faint">{p.description}</div>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Linha discreta de projeto vinculado */}
          <div className="flex items-center gap-1.5 border-b border-line/50 px-3 py-1 text-[11px] text-ink-faint">
            <button
              type="button"
              onClick={() => void pickProject()}
              className="flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-bg-3 hover:text-ink"
              title={meeting.workspaceRoot || 'Vincular esta conversa a uma pasta de projeto'}
            >
              <Icon name="folder" size={12} className={projectName ? 'text-brand' : 'text-ink-faint'} />
              <span className={projectName ? 'font-medium text-ink-dim' : ''}>{projectName || 'Vincular projeto'}</span>
            </button>
            {projectName && (
              <button type="button" onClick={() => void clearProject()} className="rounded p-0.5 hover:bg-bg-3 hover:text-ink" title="Desvincular projeto">
                <Icon name="x" size={10} />
              </button>
            )}
          </div>

          <textarea
            ref={area}
            value={text}
            rows={1}
            onChange={(e) => {
              dictation.notifyUserEdit(e.target.value);
              setText(e.target.value);
            }}
            onPaste={onPaste}
            onKeyDown={onKey}
            aria-label="Mensagem para a mesa"
            placeholder={
              active
                ? 'Enviar diretriz durante a execução...'
                : mode === 'debate'
                  ? 'Descreva o problema para a Mesa debater...'
                  : mode === 'duplo'
                    ? 'Pergunte com revisão dupla em casos de risco...'
                    : 'Peça qualquer coisa... (↑ edita última mensagem)'
            }
            className="block max-h-[220px] w-full resize-none overflow-y-auto bg-transparent px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none"
          />

          <div className="flex flex-wrap items-center gap-0.5 px-2 pb-1.5 pt-0.5">
            <IconButton icon="image" label="Anexar imagem" size={15} onClick={() => void pick('imagens')} />
            <IconButton icon="paperclip" label="Anexar arquivo(s)" size={15} onClick={() => void pick('arquivos')} />
            <IconButton icon="folder" label="Adicionar pasta ao contexto" size={15} onClick={() => void pick('pasta')} />
            <IconButton
              icon={dictation.listening ? 'micOff' : 'mic'}
              label="Ditado em tempo real (Alt+V)"
              size={15}
              active={dictation.listening}
              className={dictation.listening ? '!text-bad' : ''}
              onClick={() => dictation.toggle()}
            />
            <button
              type="button"
              onClick={() => void openPlaybooks()}
              className="ml-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ink-dim transition-colors hover:bg-bg-3 hover:text-ink"
              title="Inserir playbook"
            >
              <Icon name="book" size={13} />
              <span>Playbooks</span>
            </button>

            {!active && (
              <div className="ml-1.5 inline-flex rounded-full border border-line/80 bg-bg-1 p-0.5 text-[11px]" role="group" aria-label="Modo de envio">
                {MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMode(opt.id)}
                    title={opt.tip}
                    className={`rounded-full px-2.5 py-0.5 transition-colors ${
                      mode === opt.id ? 'bg-brand text-white font-medium' : 'text-ink-dim hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            <span className="ml-auto flex items-center gap-1.5">
              {runState.running && !isStopping && (
                <IconButton icon="pause" label="Pausar" size={14} onClick={() => void run(api().pause(meeting.id))} />
              )}
              {runState.paused && (
                <IconButton icon="play" label="Retomar" size={14} onClick={() => void run(api().resume(meeting.id))} />
              )}

              {active ? (
                isStopping ? (
                  <Button size="sm" variant="danger" icon="stop" disabled className="!rounded-full !px-3">
                    Parando...
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="danger"
                    icon="stop"
                    className="!rounded-full !bg-bad/15 !px-3 font-semibold"
                    title="Interromper imediatamente (Esc)"
                    onClick={() => void run(api().stop(meeting.id))}
                  >
                    STOP
                  </Button>
                )
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  icon={mode === 'debate' ? 'play' : 'send'}
                  className="!rounded-full !px-3.5"
                  busy={busy}
                  disabled={!online}
                  title={online ? undefined : 'Offline - modo leitura'}
                  onClick={() => void submit()}
                >
                  {mode === 'debate' ? 'Iniciar Mesa' : 'Enviar'}
                </Button>
              )}
            </span>
          </div>
        </div>

        {/* Rodape compacto */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 text-[11px] text-ink-faint">
          <span>{modeLabel}</span>
          <span className="inline-flex items-center gap-1">
            <Icon name="branch" size={11} />
            {activeBranchId || 'main'}
          </span>
          {totalTok > 0 && (
            <span>
              {fmtTokens(totalTok)} tok {totalUsage?.estimated ? 'est.' : 'real'}
            </span>
          )}
          {totalUsage?.costUsd && totalUsage.costUsd > 0 ? (
            <span>${totalUsage.costUsd.toFixed(4)}</span>
          ) : null}
          {totalUsage?.elapsedMs && totalUsage.elapsedMs > 0 ? (
            <span>{fmtDuration(totalUsage.elapsedMs)}</span>
          ) : null}
          <span className="ml-auto hidden sm:inline">
            {sendOnEnter ? 'Enter envia · Shift+Enter quebra linha' : 'Ctrl+Enter envia'}
          </span>
        </div>
      </div>
      {viewing && <TextItemModal meetingId={meeting.id} item={viewing} editable onClose={() => setViewing(null)} />}
      {modal}
    </div>
  );
}
