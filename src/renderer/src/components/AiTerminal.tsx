import { useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '../lib/clipboard';
import { useStoredState } from '../lib/hooks';
import { clearBuffer, termKey, useTermChunks, type TermChunk } from '../lib/terminal';
import type { RunSnapshot } from '../lib/types';
import { Icon } from './Icon';
import { Button, inputCls } from './ui';

const STREAM_CLS: Record<TermChunk['stream'], string> = { stdout: 'text-ink', stderr: 'text-bad/90', info: 'text-ink-faint italic' };

export function AiTerminal({ meetingId, run }: { meetingId: string; run: RunSnapshot }) {
  const key = termKey(meetingId, 'ai');
  const chunks = useTermChunks(key);
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [hideR1, setHideR1] = useStoredState('mesa.hideTerminalRound1', false);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const sources = useMemo(() => [...new Set(chunks.map((c) => c.source))], [chunks]);
  const visible = useMemo(() => chunks.filter((c) => !source || c.source === source), [chunks, source]);
  const hidden = hideR1 && run.running && run.meetingId === meetingId && run.stage === 1;

  const lines = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const out: { source: string; stream: TermChunk['stream']; text: string }[] = [];
    for (const c of visible) for (const l of c.text.split('\n')) if (l.toLowerCase().includes(q)) out.push({ source: c.source, stream: c.stream, text: l });
    return out;
  }, [visible, query]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [visible, lines, hidden]);

  const plain = (): string => (lines ? lines.map((l) => l.text).join('\n') : visible.map((c) => c.text).join(''));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <select className={`${inputCls} !w-auto !py-0.5 !text-xs`} value={source} onChange={(e) => setSource(e.target.value)} aria-label="Participante">
          <option value="">Todos os participantes</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <div className="relative min-w-[8rem] max-w-xs flex-1">
          <Icon name="search" size={12} className="pointer-events-none absolute left-2 top-1.5 text-ink-faint" />
          <input className={`${inputCls} !py-0.5 !pl-6 !text-xs`} placeholder="Buscar na saída" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-ink-dim">
          <input type="checkbox" checked={hideR1} onChange={(e) => setHideR1(e.target.checked)} /> Ocultar prévia durante a Rodada 1
        </label>
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" icon="copy" onClick={() => void copyText(plain(), 'Saída copiada.')}>Copiar</Button>
          <Button size="sm" icon="trash" onClick={() => clearBuffer(key, source || undefined)}>Limpar</Button>
        </span>
      </div>
      <div
        ref={box} className="min-h-0 flex-1 overflow-auto bg-bg-0 p-3 font-mono text-[12px] leading-relaxed"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        {hidden ? (
          <p className="text-ink-faint">Prévia oculta durante a Rodada 1 (análise independente). Será exibida ao final da etapa.</p>
        ) : lines ? (
          lines.length === 0 ? <p className="text-ink-faint">Nada encontrado.</p> :
            lines.map((l, i) => <div key={i} className={`whitespace-pre-wrap break-all ${STREAM_CLS[l.stream]}`}>{!source && <span className="mr-2 text-ink-faint">[{l.source}]</span>}{l.text}</div>)
        ) : visible.length === 0 ? (
          <p className="text-ink-faint">Sem saída das IAs ainda. O stdout/stderr das CLIs aparece aqui ao vivo.</p>
        ) : (
          visible.map((c, i) => (
            <span key={i} className={`whitespace-pre-wrap break-all ${STREAM_CLS[c.stream]}`}>
              {!source && (i === 0 || visible[i - 1].source !== c.source) && <span className="block text-ink-faint">[{c.source}]</span>}
              {c.text}
            </span>
          ))
        )}
      </div>
    </div>
  );
}
