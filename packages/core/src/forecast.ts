/**
 * 월말 예측(§4.11).
 *  - 경과 ≤ 2일: 예측 보류
 *  - 경과 3~27일: 선형 = 누적 ÷ 경과일 × 월일수 (요일 계수 미적용)
 *  - 관측 28일 이상: 요일 계수 적용 (이 저장소 1단계 데모는 10일 경과라 미적용)
 *  - 불확실성(p10/p90, 정규 근사 z=1.2816): 일비용 표준편차 × √(남은일수 × 월일수 ÷ 경과일)
 *      남은 날의 일별 흔들림(R·σ²)에 "며칠만 보고 잡은 평균 자체의 불확실성"(R²·σ²/E)을 더한 값.
 *      (예전 공식 σ·√R은 둘째 항을 빠뜨려 구간이 좁았다 — docs/spec/08-forecast-backtest.md)
 *  - 추세 감지(경과 7일 이상): 일비용에 직선을 맞춰 기울기의 t값이 2 이상이면 추세로 본다.
 *      예측값은 선형 그대로 두고, 구간만 추세 연장 예측 쪽으로 넓힌다(평탄한 달의 예측을 흔들지 않기 위해).
 * 모든 입력·출력은 원(정수).
 */
import { divRoundHalfUp } from './money';
import { median, stddev } from './stats';

export interface ForecastInput {
  /** 1일부터 경과일까지 일별 원가(원) */
  dailyKrw: readonly number[];
  monthDays: number;
  /** 관측 28일 이상일 때 쓰는 요일(0=일) — dailyKrw[0]의 요일 */
  firstDow?: number;
}

export interface ForecastResult {
  method: 'withheld' | 'linear' | 'dow';
  elapsedDays: number;
  cumulativeKrw: number;
  forecastKrw: number | null;
  p10Krw: number | null;
  p90Krw: number | null;
  /** 남은 날 일별 예측(원). 차트 점선용 */
  futureDailyKrw: number[];
  /** 추세 감지 결과(경과 7일 이상에서만) — 'up' 증가 · 'down' 감소 · null 없음/판단 보류 */
  trend: 'up' | 'down' | null;
  /** 추세를 그대로 연장했을 때 월말(원). 추세가 없으면 null */
  trendForecastKrw: number | null;
}

/** 추세 판정에 필요한 최소 관측일과 t값 */
export const TREND_MIN_DAYS = 7;
export const TREND_T = 2;

/** 일비용 직선 추세(최소제곱). 기울기 t값이 TREND_T 이상일 때만 추세로 본다 */
export function detectTrend(
  dailyKrw: readonly number[],
  monthDays: number,
): { trend: 'up' | 'down' | null; trendForecastKrw: number | null } {
  const n = dailyKrw.length;
  if (n < TREND_MIN_DAYS) return { trend: null, trendForecastKrw: null };
  const mx = (n - 1) / 2;
  let my = 0;
  for (const v of dailyKrw) my += v;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (i - mx) * (dailyKrw[i]! - my);
    sxx += (i - mx) ** 2;
  }
  const b = sxy / sxx;
  const a = my - b * mx;
  let rss = 0;
  for (let i = 0; i < n; i++) rss += (dailyKrw[i]! - (a + b * i)) ** 2;
  const se = Math.sqrt(rss / (n - 2)) / Math.sqrt(sxx);
  const t = se === 0 ? (b === 0 ? 0 : Number.POSITIVE_INFINITY) : b / se;
  if (Math.abs(t) < TREND_T) return { trend: null, trendForecastKrw: null };
  let total = my * n;
  for (let k = n; k < monthDays; k++) total += Math.max(0, a + b * k);
  return { trend: b > 0 ? 'up' : 'down', trendForecastKrw: Math.round(total) };
}

const Z90 = 1.2816;

export function forecastMonth(input: ForecastInput): ForecastResult {
  const E = input.dailyKrw.length;
  const M = input.monthDays;
  let cum = 0;
  for (const v of input.dailyKrw) cum += v;
  const remaining = M - E;

  if (E <= 2) {
    return {
      method: 'withheld',
      elapsedDays: E,
      cumulativeKrw: cum,
      forecastKrw: null,
      p10Krw: null,
      p90Krw: null,
      futureDailyKrw: [],
      trend: null,
      trendForecastKrw: null,
    };
  }

  let forecast: number;
  let future: number[];
  let method: ForecastResult['method'] = 'linear';

  if (E >= 28 && input.firstDow !== undefined) {
    method = 'dow';
    const byDow: number[][] = [[], [], [], [], [], [], []];
    input.dailyKrw.forEach((v, i) => {
      byDow[(input.firstDow! + i) % 7]!.push(v);
    });
    const med = median(input.dailyKrw) ?? 0;
    const w = byDow.map((xs) => (med === 0 ? 1 : (median(xs) ?? med) / med));
    const avg = cum / E;
    future = Array.from({ length: remaining }, (_, k) =>
      Math.round(avg * (w[(input.firstDow! + E + k) % 7] ?? 1)),
    );
    forecast = cum + future.reduce((a, b) => a + b, 0);
  } else {
    // 선형: 누적 × 월일수 ÷ 경과일 (정수 half-up)
    forecast = divRoundHalfUp(cum * M, E);
    const rest = forecast - cum;
    // 남은 날에 균등 분배(잔차는 마지막 날이 흡수 → 합계가 정확히 forecast)
    const base = remaining > 0 ? Math.floor(rest / remaining) : 0;
    future = Array.from({ length: remaining }, (_, k) =>
      k === remaining - 1 ? rest - base * (remaining - 1) : base,
    );
  }

  const sd = stddev(input.dailyKrw);
  const band = Math.round(sd * Math.sqrt(Math.max(remaining, 0) * (M / E)) * Z90);
  let p10 = forecast - band;
  let p90 = forecast + band;
  const { trend, trendForecastKrw } = detectTrend(input.dailyKrw, M);
  if (trendForecastKrw !== null) {
    p10 = Math.min(p10, trendForecastKrw - band);
    p90 = Math.max(p90, trendForecastKrw + band);
  }
  return {
    method,
    elapsedDays: E,
    cumulativeKrw: cum,
    forecastKrw: forecast,
    p10Krw: Math.max(cum, p10),
    p90Krw: p90,
    futureDailyKrw: future,
    trend,
    trendForecastKrw,
  };
}

/** 예상 소진율(%) = 월말 예상 ÷ 월 예산 × 100 */
export function projectedBurnPct(forecastKrw: number | null, budgetKrw: number): number | null {
  if (forecastKrw === null || budgetKrw <= 0) return null;
  return (forecastKrw / budgetKrw) * 100;
}

export type BurnLevel = 'normal' | 'alert' | 'downgrade' | 'hardcap';

/** 가드레일 단계 판정(히스테리시스·쿨다운은 3단계 규칙 엔진에서) */
export function burnLevel(
  burnPct: number | null,
  t: { alert: number; downgrade: number; hardcap?: number } = { alert: 80, downgrade: 100, hardcap: 120 },
): BurnLevel {
  if (burnPct === null) return 'normal';
  if (t.hardcap !== undefined && burnPct >= t.hardcap) return 'hardcap';
  if (burnPct >= t.downgrade) return 'downgrade';
  if (burnPct >= t.alert) return 'alert';
  return 'normal';
}
