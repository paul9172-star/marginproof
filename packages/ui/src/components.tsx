/**
 * 디자인 시스템 — Stripe/Datadog 톤.
 * 큰 컬러 아이콘·글로시 배지·그라디언트 금지. 1px #E5E7EB 테두리, 흰 카드, 빨강은 손실에만.
 * 비즈니스 로직 금지(숫자 포맷·표·배지·빈 상태만).
 */
import type { ReactNode } from 'react';
import { cx } from './format';

export function Card({
  title,
  action,
  children,
  className,
  padded = true,
  id,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
  id?: string;
}) {
  return (
    <section id={id} className={cx('rounded-lg border border-line bg-white', className)}>
      {(title || action) && (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-5 pb-3 sm:px-6">
          {title && <h2 className="text-[15px] font-semibold text-ink">{title}</h2>}
          {action && <div className="flex items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={cx(padded && 'px-4 pb-5 sm:px-6', !title && padded && 'pt-5')}>{children}</div>
    </section>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  tone = 'default',
  hint,
  href,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'default' | 'positive' | 'loss';
  hint?: string;
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-[13px] text-muted">
        {label}
        {hint && <InfoDot text={hint} />}
      </div>
      <div
        className={cx(
          'mt-3 text-[24px] leading-none sm:text-[28px] font-bold tracking-tight tabular-nums',
          tone === 'positive' && 'text-positive',
          tone === 'loss' && 'text-loss',
          tone === 'default' && 'text-ink',
        )}
      >
        {value}
      </div>
      {sub && <div className="mt-3 text-[13px] text-muted">{sub}</div>}
    </>
  );
  const cls = 'block rounded-lg border border-line bg-white px-4 py-5 sm:px-6 transition-colors';
  return href ? (
    <a href={href} className={cx(cls, 'hover:border-slate-300')}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function InfoDot({ text }: { text: string }) {
  return (
    <span
      title={text}
      role="img"
      aria-label={text}
      className="inline-flex size-3.5 cursor-help items-center justify-center rounded-full border border-slate-300 text-[9px] font-semibold text-slate-500"
    >
      i
    </span>
  );
}

export type BadgeTone = 'neutral' | 'positive' | 'loss' | 'warn' | 'info' | 'muted';

export function Badge({
  children,
  tone = 'neutral',
  className,
  title,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex max-w-full items-center gap-1 whitespace-normal rounded-md sm:whitespace-nowrap px-2 py-0.5 text-[12px] font-medium',
        tone === 'neutral' && 'bg-slate-100 text-slate-700',
        tone === 'positive' && 'bg-emerald-50 text-emerald-700',
        tone === 'loss' && 'bg-red-50 text-red-700',
        tone === 'warn' && 'bg-amber-50 text-amber-700',
        tone === 'info' && 'bg-blue-50 text-blue-700',
        tone === 'muted' && 'border border-line bg-white text-slate-500',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 얇은 진행 바. 100% 이상이면 빨강(손실 신호) */
export function ProgressBar({
  value,
  max = 100,
  danger = 100,
  label,
}: {
  value: number | null;
  max?: number;
  danger?: number;
  label?: string;
}) {
  const v = value ?? 0;
  const w = Math.max(0, Math.min(100, (v / max) * 100));
  return (
    <div
      className="h-1.5 w-full min-w-24 overflow-hidden rounded-full bg-slate-100"
      role="progressbar"
      aria-valuenow={Math.round(v)}
      aria-label={label}
    >
      <div
        className={cx('h-full rounded-full', v >= danger ? 'bg-loss' : 'bg-accent')}
        style={{ width: `${w}%` }}
      />
    </div>
  );
}

export function EmptyState({
  title,
  body,
  actions,
}: {
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line px-6 py-12 text-center">
      <div className="text-[14px] font-semibold text-ink">{title}</div>
      {body && <div className="max-w-md text-[13px] text-muted">{body}</div>}
      {actions && <div className="mt-3 flex gap-2">{actions}</div>}
    </div>
  );
}

/** 표 — 행 40px, 숫자 우측 정렬 tabular-nums */
export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={cx('w-full border-collapse text-[13px]', className)}>{children}</table>
    </div>
  );
}

export function Th({
  children,
  align = 'left',
  className,
}: {
  children?: ReactNode;
  align?: 'left' | 'right' | 'center';
  className?: string;
}) {
  return (
    <th
      scope="col"
      className={cx(
        'h-10 border-y border-line bg-canvas px-3 text-[12px] font-medium whitespace-nowrap text-muted first:pl-4 last:pr-4 sm:px-4 sm:first:pl-6 sm:last:pr-6',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        align === 'left' && 'text-left',
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  align = 'left',
  className,
  mono,
}: {
  children?: ReactNode;
  align?: 'left' | 'right' | 'center';
  className?: string;
  mono?: boolean;
}) {
  return (
    <td
      className={cx(
        'h-11 border-b border-line px-3 whitespace-nowrap text-ink first:pl-4 last:pr-4 sm:px-4 sm:first:pl-6 sm:last:pr-6',
        align === 'right' && 'text-right tabular-nums',
        align === 'center' && 'text-center',
        mono && 'font-mono text-[12px]',
        className,
      )}
    >
      {children}
    </td>
  );
}

export function Delta({
  value,
  digits = 1,
  invert = false,
  suffix = '%',
}: {
  value: number | null;
  digits?: number;
  invert?: boolean;
  suffix?: string;
}) {
  if (value === null || !Number.isFinite(value)) return <span className="text-muted">—</span>;
  // 원가 증가는 나쁜 신호(invert=true). 색 + 기호 병행
  const bad = invert ? value > 0 : value < 0;
  return (
    <span className={cx('tabular-nums', value === 0 ? 'text-muted' : bad ? 'text-loss' : 'text-positive')}>
      {value > 0 ? '▲ +' : value < 0 ? '▼ ' : ''}
      {value.toFixed(digits)}
      {suffix}
    </span>
  );
}

export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="mt-1 text-[20px] font-semibold tracking-tight tabular-nums text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-muted">{sub}</div>}
    </div>
  );
}

export function Note({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warn' }) {
  return (
    <p
      className={cx(
        'rounded-md px-3 py-2 text-[12px] leading-relaxed',
        tone === 'neutral' && 'bg-canvas text-muted',
        tone === 'warn' && 'bg-amber-50 text-amber-800',
      )}
    >
      {children}
    </p>
  );
}
