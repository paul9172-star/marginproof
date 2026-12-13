/**
 * 유저 단위 AI 원가 차감 마진과 상태 판정.
 *
 *   AI 원가 차감 마진 = 월 구독료 − AI 변동원가(월말 예상)
 *   AI 원가 차감 마진율 = AI 원가 차감 마진 / 월 구독료
 *
 * 인프라·인건비·결제수수료는 빠져 있다(총마진 아님). 화면에도 그대로 밝힌다.
 *
 * 월 중간(예: 10일 경과)에는 "이번 달 누적 원가"를 구독료와 바로 비교하면 마진이 부풀어 보인다.
 * 그래서 판정은 `누적 원가 × 월일수 ÷ 경과일` (월말 예상 원가)로 한다. 누적값도 함께 보여 준다.
 */
import { microsToKrw } from './money';

export type UserState = 'pending' | 'normal' | 'watch' | 'deficit' | 'downgraded' | 'excluded';

export const USER_STATE_LABEL: Record<UserState, string> = {
  pending: '판정 보류',
  normal: '정상',
  watch: '주의',
  deficit: '적자',
  downgraded: '자동 강등됨',
  excluded: '제외',
};

export interface SafetyConfig {
  /** 30일 환산 최소 호출 수 */
  minCalls30d: number;
  /** 월 환산 최소 원가(원) */
  minCostKrw: number;
  /** 신규 유예 일수 */
  graceDays: number;
  /** 연속 조건 일수 */
  streakDays: number;
  /** 주의 기준 마진율(0.2 = 20%) */
  watchMarginRatio: number;
}

export const DEFAULT_SAFETY: SafetyConfig = {
  minCalls30d: 20,
  minCostKrw: 1000,
  graceDays: 7,
  streakDays: 3,
  watchMarginRatio: 0.2,
};

export interface UserMonthInput {
  userRef: string;
  plan: string;
  /** 월 환산 구독료(연간 결제는 ÷12 해서 넣는다) */
  monthlyFeeKrw: number;
  /** 구독 시작일이 이번 달 몇 일째인지(이전 달이면 0 이하) */
  subscribedDay: number;
  /** 1일차부터 경과일까지 일별 원가(마이크로 USD)와 호출·업무 수. 길이 = elapsedDays */
  dailyCostMicros: readonly number[];
  dailyCalls: readonly number[];
  dailyTraces: readonly number[];
  excluded?: boolean;
  downgraded?: boolean;
}

export interface MonthContext {
  elapsedDays: number;
  monthDays: number;
  usdKrw: number;
  safety?: SafetyConfig;
}

export interface UserMarginResult {
  userRef: string;
  plan: string;
  revenueKrw: number;
  mtdCostKrw: number;
  projectedCostKrw: number;
  marginKrw: number;
  marginPct: number | null;
  mtdTraces: number;
  mtdCalls: number;
  projectedTraces: number;
  negStreak: number;
  watchStreak: number;
  state: UserState;
  /** 판정 보류 사유 */
  pendingReason?: 'sample' | 'new_user';
}

/** 누적 원가를 월말 예상으로 환산(마이크로 USD, 정수 half-up) */
export function projectMicros(cumMicros: number, day: number, monthDays: number): number {
  if (day <= 0) return 0;
  const n = cumMicros * monthDays;
  const q = Math.floor(n / day);
  return (n - q * day) * 2 >= day ? q + 1 : q;
}

export function computeUserMargin(u: UserMonthInput, ctx: MonthContext): UserMarginResult {
  const cfg = ctx.safety ?? DEFAULT_SAFETY;
  const { elapsedDays: E, monthDays: M, usdKrw } = ctx;
  if (u.dailyCostMicros.length !== E) throw new RangeError('dailyCostMicros 길이는 경과일과 같아야 합니다');

  const fee = u.monthlyFeeKrw;
  const marginAtDay: number[] = [];
  const pctAtDay: (number | null)[] = [];
  let cum = 0;
  for (let d = 1; d <= E; d++) {
    cum += u.dailyCostMicros[d - 1] as number;
    const projKrw = microsToKrw(projectMicros(cum, d, M), usdKrw);
    const m = fee - projKrw;
    marginAtDay.push(m);
    pctAtDay.push(fee === 0 ? null : m / fee);
  }
  const mtdMicros = cum;
  const mtdCostKrw = microsToKrw(mtdMicros, usdKrw);
  const projectedCostKrw = microsToKrw(projectMicros(mtdMicros, E, M), usdKrw);
  const marginKrw = fee - projectedCostKrw;
  const marginPct = fee === 0 ? null : (marginKrw / fee) * 100;

  const negStreak = trailingStreak(marginAtDay, (m) => m < 0);
  const watchStreak = trailingStreak(pctAtDay, (p) => p !== null && p < cfg.watchMarginRatio);

  const mtdCalls = sum(u.dailyCalls);
  const mtdTraces = sum(u.dailyTraces);
  const projectedTraces = Math.round((mtdTraces * M) / E);
  // 최소 표본: 관측 호출 수를 30일로 환산해 20콜 이상 & 월 환산 원가 ₩1,000 이상
  const calls30 = (mtdCalls * 30) / E;
  const daysSinceSub = E - u.subscribedDay + 1;

  let state: UserState;
  let pendingReason: UserMarginResult['pendingReason'];
  if (u.excluded) state = 'excluded';
  else if (u.downgraded) state = 'downgraded';
  else if (u.subscribedDay > 0 && daysSinceSub < cfg.graceDays) {
    state = 'pending';
    pendingReason = 'new_user';
  } else if (calls30 < cfg.minCalls30d || projectedCostKrw < cfg.minCostKrw) {
    state = 'pending';
    pendingReason = 'sample';
  } else if (marginKrw < 0 && negStreak >= cfg.streakDays) state = 'deficit';
  else if (marginPct !== null && marginPct < cfg.watchMarginRatio * 100 && watchStreak >= cfg.streakDays)
    state = 'watch';
  else state = 'normal';

  return {
    userRef: u.userRef,
    plan: u.plan,
    revenueKrw: fee,
    mtdCostKrw,
    projectedCostKrw,
    marginKrw,
    marginPct,
    mtdTraces,
    mtdCalls,
    projectedTraces,
    negStreak,
    watchStreak,
    state,
    pendingReason,
  };
}

function trailingStreak<T>(xs: readonly T[], pred: (x: T) => boolean): number {
  let n = 0;
  for (let i = xs.length - 1; i >= 0; i--) {
    if (pred(xs[i] as T)) n++;
    else break;
  }
  return n;
}

function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

/** 서비스 단위 AI 원가 차감 마진(월 매출 vs 월말 예상 원가) */
export function serviceMargin(
  revenueKrw: number,
  projectedCostKrw: number,
): { marginKrw: number; marginPct: number | null } {
  const marginKrw = revenueKrw - projectedCostKrw;
  return { marginKrw, marginPct: revenueKrw === 0 ? null : (marginKrw / revenueKrw) * 100 };
}

/** 구독료(원)를 건당 원가로 나눠 손익분기 사용량 */
export function breakEvenUses(monthlyFeeKrw: number, unitCostKrw: number): number {
  return unitCostKrw <= 0 ? Number.POSITIVE_INFINITY : monthlyFeeKrw / unitCostKrw;
}
