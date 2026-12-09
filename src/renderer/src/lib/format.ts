import type { ConnectionState, MeetingEvent, MeetingState, Outcome, ProviderId, Role, Turn } from './types';

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}min`;
  if (m > 0) return `${m}min ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

export function fmtTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtNum(n: number): string { return n.toLocaleString('pt-BR'); }

export function countLines(text: string): number { return text.split('\n').length; }

export const STAGE_NAMES: Record<number, string> = {
  1: 'Análise independente',
  2: 'Revelação',
  3: 'Debate e réplica',
  4: 'Advogado do Diabo',
  5: 'Revisão',
  6: 'Conclusão'
};

export const PROVIDER_COLOR: Record<ProviderId, string> = {
  claude: '#d49a70',
  codex: '#6fb7a0',
  gemini: '#7f9fe0'
};

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  conectado: 'Conectado',
  desconectado: 'Desconectado',
  expirado: 'Sessão expirada',
  nao_instalada: 'CLI não instalada',
  erro: 'Erro'
};
export const CONNECTION_TONE: Record<ConnectionState, Tone> = {
  conectado: 'ok', desconectado: 'neutral', expirado: 'warn', nao_instalada: 'warn', erro: 'bad'
};

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'devil' | 'brand';

export function meetingStateTone(s: MeetingState): Tone {
  switch (s) {
    case 'Em andamento': return 'brand';
    case 'Pausada': return 'warn';
    case 'Concluída': return 'ok';
    case 'Encerrada com falha parcial': return 'bad';
    case 'Encerrada por limite': return 'warn';
    default: return 'neutral';
  }
}

export function outcomeTone(o: Outcome): Tone {
  switch (o) {
    case 'Consenso alcançado': return 'ok';
    case 'Consenso parcial':
    case 'Limite de execução atingido':
    case 'Análise individual (sem consenso multi-IA)': return 'warn';
    case 'Divergência persistente':
    case 'Falha de um ou mais participantes': return 'bad';
    default: return 'neutral';
  }
}

export function roleTone(r: Role | ''): Tone { return r === 'Advogado do Diabo' ? 'devil' : 'neutral'; }

export function eventTime(e: MeetingEvent): number {
  const iso = e.type === 'turn' ? e.startedAt : e.at;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export function cycleDurationMs(events: MeetingEvent[], cycle: number): number {
  let min = Infinity;
  let max = 0;
  for (const e of events) {
    if (e.cycle !== cycle) continue;
    const t = eventTime(e);
    if (!t) continue;
    min = Math.min(min, t);
    max = Math.max(max, e.type === 'turn' ? t + (e as Turn).durationMs : t);
  }
  return Number.isFinite(min) ? Math.max(0, max - min) : 0;
}
