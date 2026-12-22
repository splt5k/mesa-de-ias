import type { MeetingLimits } from '../lib/types';
import { Field, inputCls } from './ui';

const FIELDS: { key: keyof MeetingLimits; label: string; min: number; max: number; defaultVal?: number; hint?: string }[] = [
  { key: 'maxReplyRounds', label: 'Rodadas de réplica (1-10)', min: 1, max: 10 },
  { key: 'perReplyTimeoutSec', label: 'Timeout por resposta (s)', min: 10, max: 7200 },
  { key: 'cycleTimeoutSec', label: 'Timeout do ciclo (s)', min: 30, max: 86400 },
  { key: 'contextCharBudget', label: 'Orçamento de contexto (caracteres)', min: 1000, max: 5_000_000, hint: 'Por participante, na rodada 1.' },
  { key: 'attachmentsMaxMb', label: 'Anexos - máximo total (MB)', min: 1, max: 4096 },
  { key: 'maxFileKb', label: 'Tamanho máximo por arquivo (KB)', min: 1, max: 102400 },
  { key: 'tokenBudgetPerCycle', label: 'Orçamento de tokens por ciclo (0 = livre)', min: 0, max: 5_000_000, defaultVal: 0, hint: 'Bloqueia próxima etapa se exceder, com opção Continuar.' },
  { key: 'riskPatchMaxLines', label: 'Limite de linhas para revisão Duplo', min: 5, max: 500, defaultVal: 40, hint: 'Patches maiores acionam revisão cirúrgica antes da confirmação.' }
];

export function LimitsForm({ value, onChange }: { value: MeetingLimits; onChange: (v: MeetingLimits) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {FIELDS.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint}>
          <input
            className={inputCls} type="number" min={f.min} max={f.max} value={value[f.key] ?? f.defaultVal ?? f.min}
            onChange={(e) => {
              const n = Number(e.target.value);
              onChange({ ...value, [f.key]: Number.isFinite(n) ? Math.min(f.max, Math.max(f.min, Math.round(n))) : f.min });
            }}
          />
        </Field>
      ))}
    </div>
  );
}
