import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { PROVIDER_COLOR, type Tone } from '../lib/format';
import { PROVIDER_LABEL, type ProviderId } from '../lib/types';
import { Icon, Spinner, type IconName } from './Icon';

export const inputCls =
  'w-full rounded-md bg-bg-0 border border-line px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:border-brand disabled:opacity-50';
export const labelCls = 'block text-xs text-ink-dim mb-1';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ok';
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md';
  icon?: IconName;
  busy?: boolean;
}

const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand-strong text-white hover:bg-brand border-transparent',
  secondary: 'bg-bg-3 text-ink hover:bg-bg-4 border-line',
  ghost: 'bg-transparent text-ink-dim hover:text-ink hover:bg-bg-3 border-transparent',
  danger: 'bg-transparent text-bad hover:bg-bad/10 border-bad/40',
  ok: 'bg-ok/15 text-ok hover:bg-ok/25 border-ok/40'
};

export function Button({ variant = 'secondary', size = 'md', icon, busy, children, className = '', disabled, ...rest }: ButtonProps) {
  const pad = size === 'sm' ? 'px-2 py-1 text-xs gap-1.5' : 'px-3 py-1.5 text-sm gap-2';
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center rounded-md border font-medium transition-colors whitespace-nowrap ${pad} ${VARIANT[variant]} ${className}`}
      {...rest}
    >
      {busy ? <Spinner size={size === 'sm' ? 12 : 14} /> : icon ? <Icon name={icon} size={size === 'sm' ? 13 : 15} /> : null}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { icon: IconName; label: string; active?: boolean; size?: number }
export function IconButton({ icon, label, active, size = 16, className = '', ...rest }: IconButtonProps) {
  return (
    <button
      type="button" title={label} aria-label={label}
      className={`inline-flex items-center justify-center rounded-md p-1.5 transition-colors ${active ? 'bg-bg-4 text-ink' : 'text-ink-dim hover:text-ink hover:bg-bg-3'} ${className}`}
      {...rest}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

const TONE: Record<Tone, string> = {
  neutral: 'bg-bg-3 text-ink-dim border-line',
  ok: 'bg-ok/10 text-ok border-ok/30',
  warn: 'bg-warn/10 text-warn border-warn/30',
  bad: 'bg-bad/10 text-bad border-bad/30',
  devil: 'bg-devil/10 text-devil border-devil/30',
  brand: 'bg-brand/10 text-brand border-brand/30'
};
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-ink-dim', ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', devil: 'text-devil', brand: 'text-brand'
};
export const TONE_BORDER: Record<Tone, string> = {
  neutral: 'border-line', ok: 'border-ok/50', warn: 'border-warn/50', bad: 'border-bad/50', devil: 'border-devil/50', brand: 'border-brand/50'
};

export function Badge({ tone = 'neutral', children, className = '', title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-[11px] leading-4 whitespace-nowrap ${TONE[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function ProviderBadge({ provider, className = '' }: { provider: ProviderId; className?: string }) {
  const c = PROVIDER_COLOR[provider];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-1.5 py-px text-[11px] leading-4 whitespace-nowrap ${className}`}
      style={{ borderColor: `${c}55`, color: c, backgroundColor: `${c}12` }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c }} />
      {PROVIDER_LABEL[provider]}
    </span>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} title={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors ${checked ? 'bg-brand-strong border-brand-strong' : 'bg-bg-3 border-line'}`}
    >
      <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

export function Notice({ tone = 'warn', children, className = '' }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <div className={`flex gap-2 rounded-md border px-3 py-2 text-xs leading-relaxed ${TONE[tone]} ${className}`}>
      <Icon name={tone === 'ok' || tone === 'brand' || tone === 'neutral' ? 'info' : 'alert'} size={14} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className = '' }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void; className?: string }) {
  return (
    <div role="tablist" className={`flex gap-1 overflow-x-auto ${className}`}>
      {tabs.map((t) => (
        <button
          key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${value === t.id ? 'bg-bg-4 text-ink' : 'text-ink-dim hover:text-ink hover:bg-bg-3'}`}
        >
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className="ml-1.5 rounded bg-brand/20 px-1 text-[10px] text-brand">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 mt-4 flex items-center justify-between first:mt-0">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">{children}</h3>
      {right}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-ink-faint">{hint}</span>}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-xs text-ink-faint">{children}</p>;
}
