/**
 * 숫자 표기 규칙(§2.9) — 화면·문서·PR 코멘트가 같은 포맷을 쓴다.
 *  - ₩ 접두, 천 단위 콤마, 총액 1원 단위
 *  - 건당 원가: ₩100 미만 1원 / 이상 10원 단위
 *  - 증감: +14.2% 형태 + ▲▼ 기호 병행(색만으로 의미 전달 금지)
 */
const nf = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

export function won(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return `${r < 0 ? '-' : ''}₩${nf.format(Math.abs(r))}`;
}

export function wonSigned(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return `${r > 0 ? '+' : r < 0 ? '-' : ''}₩${nf.format(Math.abs(r))}`;
}

/** 건당 원가 표시 */
export function unitWon(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const step = a < 100 ? 1 : 10;
  const r = Math.floor(a / step + 0.5 + 1e-9) * step;
  return `${n < 0 ? '-' : ''}₩${nf.format(r)}`;
}

/** 건당 원가 정확값(소수 2자리) — 툴팁·검산용 */
export function exactWon(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `₩${n.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** 큰 금액 축약(차트 축) */
export function wonShort(n: number): string {
  const a = Math.abs(n);
  if (a >= 100_000_000) return `₩${(n / 100_000_000).toFixed(1)}억`;
  if (a >= 10_000) return `₩${nf.format(Math.round(n / 10_000))}만`;
  return won(n);
}

export function num(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return nf.format(n);
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)}%`;
}

export function pctSigned(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const s = n.toFixed(digits);
  return `${n > 0 ? '+' : ''}${s}%`;
}

export function arrow(n: number | null | undefined): string {
  if (n === null || n === undefined || n === 0) return '';
  return n > 0 ? '▲' : '▼';
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return nf.format(n);
}

export function shortDate(iso: string): string {
  // 2026-12-01 → 12.01
  return `${iso.slice(5, 7)}.${iso.slice(8, 10)}`;
}

export function dotDate(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, '.');
}

export function cx(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(' ');
}
