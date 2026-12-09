import { useState } from 'react';
import { api, run } from '../lib/api';
import { fmtTime } from '../lib/format';
import { acaoResumo, TIPO_ACAO } from '../lib/structured';
import type { AcaoProposta, ActionRecord, ActionStatus, ChangeLogEntry, MeetingDetail } from '../lib/types';
import { Modal } from './Modal';
import { Badge, Button, Empty, Field, Notice, SectionTitle, inputCls } from './ui';
import type { Tone } from '../lib/format';

const STATUS_TONE: Record<ActionStatus, Tone> = {
  pendente: 'warn', aprovada: 'brand', rejeitada: 'neutral', executada: 'ok', falhou: 'bad', desfeita: 'neutral'
};

function Diff({ record }: { record: ActionRecord }) {
  const lines = record.preview.lines;
  if (lines.length === 0) return <p className="text-xs text-ink-faint">Sem prévia de diff.</p>;
  return (
    <pre className="max-h-64 overflow-auto rounded-md border border-line bg-bg-0 py-1 font-mono text-[11.5px] leading-relaxed">
      {lines.map((l, i) => (
        <div key={i} className={`whitespace-pre px-2 ${l.op === '+' ? 'bg-ok/15 text-ok' : l.op === '-' ? 'bg-bad/15 text-bad' : 'text-ink-dim'}`}>
          <span className="select-none opacity-70">{l.op === ' ' ? '  ' : `${l.op} `}</span>{l.text}
        </div>
      ))}
    </pre>
  );
}

function EditModal({ record, onClose, onSubmit }: { record: ActionRecord; onClose: () => void; onSubmit: (edited: Partial<AcaoProposta>) => void }) {
  const [a, setA] = useState<AcaoProposta>(record.proposal);
  const set = (patch: Partial<AcaoProposta>): void => setA((x) => ({ ...x, ...patch }));
  const files = a.tipo === 'criar_arquivo' || a.tipo === 'editar_arquivo' || a.tipo === 'mover_arquivo' || a.tipo === 'remover_arquivo';

  const submit = (): void => {
    const edited: Partial<AcaoProposta> = {};
    (Object.keys(a) as (keyof AcaoProposta)[]).forEach((k) => { if (a[k] !== record.proposal[k]) (edited as Record<string, unknown>)[k] = a[k]; });
    onSubmit(edited);
  };

  return (
    <Modal title={`Editar antes de executar — ${TIPO_ACAO[a.tipo]}`} size="lg" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={submit}>Aprovar com edições</Button></>}>
      <div className="space-y-3">
        {files && <Field label="Caminho"><input className={`${inputCls} font-mono`} value={a.caminho} onChange={(e) => set({ caminho: e.target.value })} /></Field>}
        {a.tipo === 'mover_arquivo' && <Field label="Destino"><input className={`${inputCls} font-mono`} value={a.destino} onChange={(e) => set({ destino: e.target.value })} /></Field>}
        {(a.tipo === 'criar_arquivo' || a.tipo === 'editar_arquivo') && (
          <Field label="Conteúdo final"><textarea className={`${inputCls} h-64 resize-y font-mono text-xs`} value={a.conteudo} onChange={(e) => set({ conteudo: e.target.value })} /></Field>
        )}
        {a.tipo === 'executar_ssh' && <Field label="Comando"><textarea className={`${inputCls} h-24 font-mono text-xs`} value={a.comando} onChange={(e) => set({ comando: e.target.value })} /></Field>}
        {a.tipo === 'acao_web' && (
          <>
            <Field label="Ação">
              <select className={inputCls} value={a.acao_web} onChange={(e) => set({ acao_web: e.target.value as AcaoProposta['acao_web'] })}>
                {(['navegar', 'clicar', 'preencher', 'extrair'] as const).map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </Field>
            <Field label="URL"><input className={`${inputCls} font-mono`} value={a.url} onChange={(e) => set({ url: e.target.value })} /></Field>
            <Field label="Seletor"><input className={`${inputCls} font-mono`} value={a.seletor} onChange={(e) => set({ seletor: e.target.value })} /></Field>
            <Field label="Valor"><input className={inputCls} value={a.valor} onChange={(e) => set({ valor: e.target.value })} /></Field>
          </>
        )}
      </div>
    </Modal>
  );
}

function ActionCard({ record, meetingId }: { record: ActionRecord; meetingId: string }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const act = async (name: string, fn: () => Promise<{ ok: boolean }>): Promise<void> => { setBusy(name); await fn(); setBusy(''); };
  const p = record.proposal;

  return (
    <article className="rounded-md border border-line bg-bg-2 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="brand">{TIPO_ACAO[p.tipo]}</Badge>
        <Badge tone={STATUS_TONE[record.status]}>{record.status}</Badge>
        <span className="text-[11px] text-ink-faint">{record.proposedBy}</span>
        {record.editedByChair && <Badge tone="brand">editada</Badge>}
      </div>
      <p className="mt-1.5 text-sm font-medium">{record.preview.title || acaoResumo(p)}</p>
      <p className="break-all font-mono text-[11px] text-ink-dim">{acaoResumo(p)}</p>
      {p.justificativa && <p className="mt-1 text-xs text-ink-dim">{p.justificativa}</p>}
      {record.preview.warning && <Notice tone="warn" className="mt-2">{record.preview.warning}</Notice>}
      <div className="mt-2"><Diff record={record} /></div>
      {record.output && <pre className="mt-2 max-h-32 overflow-auto rounded-md border border-line bg-bg-0 p-2 font-mono text-[11px]">{record.output}</pre>}
      <div className="mt-2 flex flex-wrap gap-2">
        {record.status === 'pendente' && (
          <>
            <Button size="sm" variant="ok" icon="check" busy={busy === 'ap'} onClick={() => void act('ap', () => run(api().approveAction(meetingId, record.id)))}>Aprovar</Button>
            <Button size="sm" variant="danger" icon="x" busy={busy === 'rj'} onClick={() => void act('rj', () => run(api().rejectAction(meetingId, record.id)))}>Rejeitar</Button>
            <Button size="sm" icon="edit" onClick={() => setEditing(true)}>Editar antes de executar</Button>
          </>
        )}
        {record.status === 'executada' && (
          <Button size="sm" icon="undo" busy={busy === 'rb'} onClick={() => void act('rb', () => run(api().rollbackAction(meetingId, record.id), 'Ação desfeita.'))}>Desfazer</Button>
        )}
      </div>
      {editing && (
        <EditModal record={record} onClose={() => setEditing(false)}
          onSubmit={(edited) => { setEditing(false); void act('ap', () => run(api().approveAction(meetingId, record.id, edited))); }} />
      )}
    </article>
  );
}

function LogRow({ e }: { e: ChangeLogEntry }) {
  return (
    <li className="border-b border-line px-2.5 py-1.5 last:border-0">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-mono text-ink-faint">#{e.seq}</span>
        <span className="text-ink-faint">{fmtTime(e.at)}</span>
        <Badge tone={STATUS_TONE[e.status]}>{e.event}</Badge>
        <span className="text-ink-dim">{e.proposedBy}</span>
      </div>
      <p className="mt-0.5 break-all font-mono text-[11.5px]">{e.resource}</p>
      {e.detail && <p className="text-xs text-ink-dim">{e.detail}</p>}
      {(e.before || e.after || e.output) && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-ink-faint hover:text-ink">Detalhes</summary>
          {e.before && <pre className="mt-1 max-h-32 overflow-auto rounded border border-line bg-bg-0 p-1.5 font-mono text-[11px] text-bad/90">{e.before}</pre>}
          {e.after && <pre className="mt-1 max-h-32 overflow-auto rounded border border-line bg-bg-0 p-1.5 font-mono text-[11px] text-ok/90">{e.after}</pre>}
          {e.output && <pre className="mt-1 max-h-32 overflow-auto rounded border border-line bg-bg-0 p-1.5 font-mono text-[11px]">{e.output}</pre>}
        </details>
      )}
    </li>
  );
}

export function ActionsTab({ detail }: { detail: MeetingDetail }) {
  const { actions, log, meeting } = detail;
  const pending = actions.filter((a) => a.status === 'pendente');
  const others = actions.filter((a) => a.status !== 'pendente').slice().reverse();
  return (
    <div>
      {meeting.permission === 'somente_leitura' && <Notice tone="neutral" className="mb-3">Reunião em modo somente leitura: ações propostas não serão executadas. Altere em “Regras & Limites”.</Notice>}
      <SectionTitle>Pendentes de aprovação ({pending.length})</SectionTitle>
      {pending.length === 0 ? <Empty>Nenhuma ação aguardando aprovação.</Empty> : <div className="space-y-2.5">{pending.map((a) => <ActionCard key={a.id} record={a} meetingId={meeting.id} />)}</div>}

      {others.length > 0 && (
        <>
          <SectionTitle>Decididas e executadas</SectionTitle>
          <div className="space-y-2.5">{others.map((a) => <ActionCard key={a.id} record={a} meetingId={meeting.id} />)}</div>
        </>
      )}

      <SectionTitle>Log de mudanças (imutável)</SectionTitle>
      {log.length === 0 ? <Empty>Nenhuma mudança registrada.</Empty> : <ul className="rounded-md border border-line">{log.map((e) => <LogRow key={e.seq} e={e} />)}</ul>}
    </div>
  );
}
