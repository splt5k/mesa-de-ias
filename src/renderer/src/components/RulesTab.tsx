import { useState } from 'react';
import { api, errMsg } from '../lib/api';
import { toast } from '../lib/toast';
import { PROVIDER_LABEL, PROVIDER_IDS, type Meeting, type MeetingLimits, type PermissionMode, type ProviderId } from '../lib/types';
import { LimitsForm } from './LimitsForm';
import { Button, Field, Notice, SectionTitle, inputCls } from './ui';

export function RulesTab({ meeting }: { meeting: Meeting }) {
  const [permission, setPermission] = useState<PermissionMode>(meeting.permission);
  const [limits, setLimits] = useState<MeetingLimits>(meeting.limits);
  const [reporter, setReporter] = useState<ProviderId | ''>(meeting.reporter);
  const [busy, setBusy] = useState(false);

  const dirty = permission !== meeting.permission || reporter !== meeting.reporter || JSON.stringify(limits) !== JSON.stringify(meeting.limits);

  const save = async (): Promise<void> => {
    setBusy(true);
    try { await api().updateMeeting(meeting.id, { permission, limits, reporter }); toast.ok('Regras salvas.'); } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };

  return (
    <div>
      <SectionTitle>Permissão</SectionTitle>
      <div className="space-y-2">
        {([
          ['somente_leitura', 'Somente leitura', 'As IAs analisam e propõem; nenhuma ação é executada.'],
          ['acao_autorizada', 'Ação com autorização', 'As IAs podem propor ações (arquivos, SSH, web). Cada uma só é executada após sua aprovação.']
        ] as const).map(([id, title, desc]) => (
          <label key={id} className={`flex cursor-pointer gap-2.5 rounded-md border p-2.5 ${permission === id ? 'border-brand/60 bg-brand/5' : 'border-line hover:bg-bg-2'}`}>
            <input type="radio" name="perm" className="mt-0.5" checked={permission === id} onChange={() => setPermission(id)} />
            <span><span className="block text-sm font-medium">{title}</span><span className="text-xs text-ink-dim">{desc}</span></span>
          </label>
        ))}
      </div>
      {permission === 'acao_autorizada' && <Notice tone="warn" className="mt-2">Revise sempre o diff e o destino antes de aprovar. Ações executadas ficam no log imutável.</Notice>}

      <SectionTitle>Limites desta reunião</SectionTitle>
      <LimitsForm value={limits} onChange={setLimits} />

      <SectionTitle>Relatoria</SectionTitle>
      <Field label="Relator da síntese narrativa" hint="Opcional. O quadro auditável é sempre gerado deterministicamente.">
        <select className={inputCls} value={reporter} onChange={(e) => setReporter(e.target.value as ProviderId | '')}>
          <option value="">Sem relator definido</option>
          {PROVIDER_IDS.map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
        </select>
      </Field>

      <div className="mt-4 flex gap-2">
        <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>Salvar regras</Button>
        {dirty && <Button variant="ghost" onClick={() => { setPermission(meeting.permission); setLimits(meeting.limits); setReporter(meeting.reporter); }}>Descartar</Button>}
      </div>
    </div>
  );
}
