import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../../demo-data/src/prng';
import {
  aggregateTraces,
  breakEvenUses,
  type CallRecord,
  type CallStatus,
  computeUserMargin,
  leakBreakdown,
  percentile,
  projectMicros,
  unitCostSummary,
} from '../src';

describe('업무(trace) 합산 불변식', () => {
  it('normal + failed + retry + aborted === total (무작위 1만 호출)', () => {
    const rng = mulberry32(7);
    const statuses: CallStatus[] = ['ok', 'error', 'timeout', 'aborted'];
    const calls: CallRecord[] = Array.from({ length: 10_000 }, (_, i) => ({
      traceUid: `t${i % 1_700}`,
      model: 'gpt-4o',
      inputTokens: 100,
      outputTokens: 10,
      costMicros: Math.floor(rng() * 100_000),
      status: statuses[Math.floor(rng() * 4)]!,
      isRetry: rng() < 0.1,
      streamAborted: rng() < 0.05,
    }));
    const leak = leakBreakdown(calls);
    expect(leak.normal + leak.failed + leak.retry + leak.aborted).toBe(leak.total);
    for (const t of aggregateTraces(calls).values()) {
      expect(t.normalCost + t.failedCost + t.retryCost + t.abortedCost).toBe(t.cost);
    }
  });

  it('재시도이면서 중단된 호출은 재시도로만 센다(중복 제거)', () => {
    const leak = leakBreakdown([{ costMicros: 10, isRetry: true, streamAborted: true, status: 'aborted' }]);
    expect(leak).toEqual({ total: 10, normal: 0, failed: 0, retry: 10, aborted: 0 });
  });
});

describe('업무 1건 원가 분포', () => {
  it('nearest-rank 백분위', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
  });

  it('성공 1건당 원가 = 총원가 ÷ 성공 건수', () => {
    const s = unitCostSummary([100, 100, 100, 100], 2);
    expect(s.avgMicros).toBe(100);
    expect(s.perSuccessMicros).toBe(200);
    expect(s.smallSample).toBe(true);
    expect(s.p95Micros).toBeNull(); // 30건 미만이면 p95 숨김
  });
});

describe('AI 원가 차감 마진·상태 머신(§3.4.2)', () => {
  const ctx = { elapsedDays: 10, monthDays: 31, usdKrw: 1380 };
  const SONNET_TRACE = 390_000; // ₩538.2
  const user = (perDay: number[], over: Partial<Parameters<typeof computeUserMargin>[0]> = {}) =>
    computeUserMargin(
      {
        userRef: 'u',
        plan: 'Pro',
        monthlyFeeKrw: 29_000,
        subscribedDay: 0,
        dailyCostMicros: perDay.map((n) => n * SONNET_TRACE),
        dailyCalls: perDay.map((n) => n * 6),
        dailyTraces: perDay,
        ...over,
      },
      ctx,
    );

  it('손익분기: 구독료 ₩29,000 ÷ 건당 ₩538.2 = 53.9건/월', () => {
    expect(breakEvenUses(29_000, 538.2)).toBeCloseTo(53.88, 2);
  });

  it('월말 예상 = 누적 × 31 ÷ 경과일 (정수 half-up)', () => {
    expect(projectMicros(1_000, 10, 31)).toBe(3_100);
    expect(projectMicros(1, 2, 31)).toBe(16); // 15.5 → 16
  });

  it('매일 2건씩(월 62건) 쓰면 3일 연속 적자 → deficit', () => {
    const r = user([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
    expect(r.mtdTraces).toBe(20);
    expect(r.projectedCostKrw).toBe(33_368); // 20 × 538.2 × 3.1
    expect(r.marginKrw).toBe(-4_368);
    expect(r.state).toBe('deficit');
  });

  it('가입 7일 미만은 많이 써도 판정 보류(new_user)', () => {
    const r = user([0, 0, 0, 0, 0, 4, 4, 4, 4, 4], { subscribedDay: 6 });
    expect(r.marginKrw).toBeLessThan(0);
    expect(r.state).toBe('pending');
    expect(r.pendingReason).toBe('new_user');
  });

  it('최소 표본 미달(30일 환산 20콜 미만)은 판정 보류(sample)', () => {
    const r = user([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // 6콜 × 3 = 18콜
    expect(r.state).toBe('pending');
    expect(r.pendingReason).toBe('sample');
  });

  it('마진율 20% 미만이 3일 연속이면 watch', () => {
    // 월 환산 약 46건 → 원가 ₩24,7xx → 마진율 ~15%
    const r = user([1, 2, 1, 2, 1, 2, 1, 2, 1, 2]);
    expect(r.marginPct).toBeLessThan(20);
    expect(r.marginPct).toBeGreaterThan(0);
    expect(r.state).toBe('watch');
  });

  it('적자가 3일 연속이 아니면 아직 deficit이 아니다(연속 3일 조건)', () => {
    // 초반엔 적게, 마지막 이틀에 몰아서 사용
    const r = user([1, 1, 1, 1, 1, 1, 1, 1, 6, 6]);
    expect(r.marginKrw).toBeLessThan(0);
    expect(r.negStreak).toBeLessThan(3);
    expect(r.state).not.toBe('deficit');
  });

  it('화이트리스트는 제외', () => {
    expect(user([9, 9, 9, 9, 9, 9, 9, 9, 9, 9], { excluded: true }).state).toBe('excluded');
  });
});
