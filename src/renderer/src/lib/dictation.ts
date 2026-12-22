import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export interface DictationBufferState {
  text: string;
  interimStart: number | null;
  interimEnd: number | null;
}

export function createDictationBuffer(text = ''): DictationBufferState {
  return { text, interimStart: null, interimEnd: null };
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function needsLeadingSpace(before: string, incoming: string): boolean {
  if (!before || !incoming) return false;
  const lastChar = before[before.length - 1];
  if (/\s/.test(lastChar)) return false;
  if (/^[\s,.!?:;]/.test(incoming)) return false;
  return true;
}

export function applyDictationUpdate(
  state: DictationBufferState,
  update: { finalDelta?: string; interimText?: string; cursorPos: number }
): { state: DictationBufferState; nextCursor: number } {
  const hasInterim = state.interimStart !== null && state.interimEnd !== null;
  const replaceStart = hasInterim
    ? clamp(state.interimStart as number, 0, state.text.length)
    : clamp(update.cursorPos, 0, state.text.length);
  const replaceEnd = hasInterim
    ? clamp(Math.max(replaceStart, state.interimEnd as number), 0, state.text.length)
    : replaceStart;

  const before = state.text.slice(0, replaceStart);
  const after = state.text.slice(replaceEnd);

  const finalPart = update.finalDelta ?? '';
  const interimPart = update.interimText ?? '';

  if (!finalPart && !interimPart) {
    if (!hasInterim) {
      return { state, nextCursor: replaceStart };
    }
    return {
      state: { text: before + after, interimStart: null, interimEnd: null },
      nextCursor: replaceStart
    };
  }

  const insertedFinal = finalPart
    ? (needsLeadingSpace(before, finalPart) ? ' ' : '') + finalPart
    : '';
  const beforeInterim = before + insertedFinal;

  const insertedInterim = interimPart
    ? (needsLeadingSpace(beforeInterim, interimPart) ? ' ' : '') + interimPart
    : '';

  const nextText = beforeInterim + insertedInterim + after;
  if (insertedInterim) {
    const interimStart = beforeInterim.length;
    const interimEnd = interimStart + insertedInterim.length;
    return {
      state: { text: nextText, interimStart, interimEnd },
      nextCursor: interimEnd
    };
  }

  return {
    state: { text: nextText, interimStart: null, interimEnd: null },
    nextCursor: beforeInterim.length
  };
}

export function reconcileUserEdit(state: DictationBufferState, newText: string): DictationBufferState {
  void state;
  return { text: newText, interimStart: null, interimEnd: null };
}

export interface UseRealtimeDictationOpts {
  value: string;
  onChange: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  lang?: string;
}

export interface UseRealtimeDictationResult {
  listening: boolean;
  engine: 'webspeech' | 'windows' | null;
  interimPreview: string;
  error: string;
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => Promise<void>;
  startWindowsDictation: () => Promise<void>;
  notifyUserEdit: (newValue: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const FALLBACK_ERRORS = new Set([
  'network',
  'service-not-allowed',
  'not-allowed',
  'audio-capture'
]);

export function useRealtimeDictation(opts: UseRealtimeDictationOpts): UseRealtimeDictationResult {
  const { value, onChange, textareaRef, lang } = opts;
  const [listening, setListening] = useState(false);
  const [engine, setEngine] = useState<'webspeech' | 'windows' | null>(null);
  const [interimPreview, setInterimPreview] = useState('');
  const [error, setError] = useState('');

  const bufRef = useRef<DictationBufferState>(createDictationBuffer(value));
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const textareaRefLatest = useRef(textareaRef);
  textareaRefLatest.current = textareaRef;
  const langRef = useRef(lang);
  langRef.current = lang;

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const lastEmittedRef = useRef<string | null>(null);
  const fallbackStartedRef = useRef(false);
  const mountedRef = useRef(true);
  const listeningRef = useRef(false);
  listeningRef.current = listening;

  // Sincroniza alteracoes externas de value sem apagar o range parcial do proprio ditado.
  useEffect(() => {
    if (value === lastEmittedRef.current) {
      lastEmittedRef.current = null;
      return;
    }
    if (value !== bufRef.current.text) {
      bufRef.current = reconcileUserEdit(bufRef.current, value);
      setInterimPreview('');
    }
  }, [value]);

  const stopRecognitionInstance = useCallback((abort = false) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (abort) rec.abort();
      else rec.stop();
    } catch {
      /* instancia ja encerrada */
    }
  }, []);

  const stop = useCallback(() => {
    fallbackStartedRef.current = false;
    stopRecognitionInstance(false);
    bufRef.current = { ...bufRef.current, interimStart: null, interimEnd: null };
    setInterimPreview('');
    setEngine(null);
    setListening(false);
  }, [stopRecognitionInstance]);

  const startWindowsDictation = useCallback(async () => {
    stopRecognitionInstance(true);
    setError('');
    setInterimPreview('');
    bufRef.current = { ...bufRef.current, interimStart: null, interimEnd: null };
    textareaRefLatest.current.current?.focus();
    try {
      const r = await api().triggerDictation();
      if (!mountedRef.current) return;
      if (!r.ok) {
        setError(r.error ?? 'Nao foi possivel ativar o ditado do Windows (Win+H).');
        setEngine(null);
        setListening(false);
        return;
      }
      setEngine('windows');
      setListening(true);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setEngine(null);
      setListening(false);
    }
  }, [stopRecognitionInstance]);

  const start = useCallback(async () => {
    if (listeningRef.current) return;
    setError('');
    setInterimPreview('');
    fallbackStartedRef.current = false;
    bufRef.current = createDictationBuffer(bufRef.current.text);

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      await startWindowsDictation();
      return;
    }

    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      await startWindowsDictation();
      return;
    }

    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = langRef.current ?? 'pt-BR';

    rec.onresult = (event) => {
      if (recognitionRef.current !== rec) return;
      let finalDelta = '';
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript ?? '';
        if (!transcript) continue;
        if (res.isFinal) finalDelta += transcript;
        else interimText += transcript;
      }

      const el = textareaRefLatest.current.current;
      const cursorPos = el && typeof el.selectionStart === 'number'
        ? el.selectionStart
        : bufRef.current.text.length;

      const next = applyDictationUpdate(bufRef.current, { finalDelta, interimText, cursorPos });
      bufRef.current = next.state;
      setInterimPreview(interimText);

      lastEmittedRef.current = next.state.text;
      onChangeRef.current(next.state.text);

      requestAnimationFrame(() => {
        const target = textareaRefLatest.current.current;
        if (target && document.activeElement === target) {
          target.setSelectionRange(next.nextCursor, next.nextCursor);
        }
      });
    };

    rec.onerror = (event) => {
      if (recognitionRef.current !== rec) return;
      const code = event?.error ?? '';
      if (FALLBACK_ERRORS.has(code)) {
        if (!fallbackStartedRef.current) {
          fallbackStartedRef.current = true;
          stopRecognitionInstance(true);
          void startWindowsDictation();
        }
        return;
      }
      if (code && code !== 'aborted' && code !== 'no-speech') {
        setError(`Erro no reconhecimento de voz: ${code}`);
      }
    };

    rec.onend = () => {
      if (fallbackStartedRef.current || recognitionRef.current !== rec) return;
      recognitionRef.current = null;
      bufRef.current = { ...bufRef.current, interimStart: null, interimEnd: null };
      if (!mountedRef.current) return;
      setInterimPreview('');
      setEngine(null);
      setListening(false);
    };

    recognitionRef.current = rec;
    setEngine('webspeech');
    setListening(true);
    textareaRefLatest.current.current?.focus();

    try {
      rec.start();
    } catch {
      fallbackStartedRef.current = true;
      stopRecognitionInstance(true);
      await startWindowsDictation();
    }
  }, [startWindowsDictation, stopRecognitionInstance]);

  const toggle = useCallback(async () => {
    if (listeningRef.current) {
      stop();
    } else {
      await start();
    }
  }, [start, stop]);

  const notifyUserEdit = useCallback((newValue: string) => {
    bufRef.current = reconcileUserEdit(bufRef.current, newValue);
    lastEmittedRef.current = newValue;
    setInterimPreview('');
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fallbackStartedRef.current = false;
      stopRecognitionInstance(true);
    };
  }, [stopRecognitionInstance]);

  return {
    listening,
    engine,
    interimPreview,
    error,
    start,
    stop,
    toggle,
    startWindowsDictation,
    notifyUserEdit
  };
}
