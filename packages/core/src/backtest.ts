/**
 * 월말 예측 백테스트.
 * 한 달 전체 일별 원가(정답)를 알고 있을 때, 경과 E일째(3 ≤ E < 월일수)마다 forecastMonth를 돌려
 * 실제 월말 합계와 비교한다. 오차는 (예측 − 실제) ÷ 실제 × 100.
 */
import { type ForecastResult, forecastMonth } from './forecast';

export interface BacktestRow {
  elapsedDays: number;
  method: ForecastResult['method'];
  forecastKrw: number;
  p10Krw: number;
  p90Krw: number;
  actualKrw: number;
  /** 부호 있는 오차(%) — 양수면 과대 예측 */
  errorPct: number;
  /** 실제가 p10~p90 안에 들어왔는가 */
  covered: boolean;
}

export function backtestMonth(
  fullMonthKrw: readonly number[],
  opts: { firstDow?: number } = {},
): BacktestRow[] {
  const M = fullMonthKrw.length;
  const actual = fullMonthKrw.reduce((a, b) => a + b, 0);
  const rows: BacktestRow[] = [];
  for (let E = 3; E < M; E++) {
    const f = forecastMonth({ dailyKrw: fullMonthKrw.slice(0, E), monthDays: M, firstDow: opts.firstDow });
    if (f.forecastKrw === null || f.p10Krw === null || f.p90Krw === null) continue;
    rows.push({
      elapsedDays: E,
      method: f.method,
      forecastKrw: f.forecastKrw,
      p10Krw: f.p10Krw,
      p90Krw: f.p90Krw,
      actualKrw: actual,
      errorPct: actual === 0 ? 0 : ((f.forecastKrw - actual) / actual) * 100,
      covered: actual >= f.p10Krw && actual <= f.p90Krw,
    });
  }
  return rows;
}

export interface BacktestSummary {
  n: number;
  /** 평균 절대 오차율(%) */
  mapePct: number;
  /** 평균 부호 오차(%) — 치우침 */
  biasPct: number;
  /** 절대 오차 90백분위(%) */
  p90AbsErrorPct: number;
  /** p10~p90 구간 적중률(%) — 목표 80% */
  coveragePct: number;
}

export function summarizeBacktest(rows: readonly BacktestRow[]): BacktestSummary {
  const n = rows.length;
  if (n === 0) return { n: 0, mapePct: 0, biasPct: 0, p90AbsErrorPct: 0, coveragePct: 0 };
  const abs = rows.map((r) => Math.abs(r.errorPct)).sort((a, b) => a - b);
  return {
    n,
    mapePct: abs.reduce((a, b) => a + b, 0) / n,
    biasPct: rows.reduce((a, r) => a + r.errorPct, 0) / n,
    p90AbsErrorPct: abs[Math.max(0, Math.ceil(0.9 * n) - 1)]!,
    coveragePct: (rows.filter((r) => r.covered).length / n) * 100,
  };
}

/** 경과일 구간: 초반(3~7일) · 중반(8~20일) · 후반(21일~) */
export type BacktestPhase = 'early' | 'mid' | 'late';
export function backtestPhase(elapsedDays: number): BacktestPhase {
  return elapsedDays <= 7 ? 'early' : elapsedDays <= 20 ? 'mid' : 'late';
}
