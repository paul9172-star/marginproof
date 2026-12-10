/**
 * 예측 품질 회귀 테스트 — docs/spec/08-forecast-backtest.md의 수치가 나빠지면 실패한다.
 * (seed 50개로 줄여 빠르게. 문서는 200개 기준이라 소수점은 조금 다를 수 있다)
 */
import { describe, expect, it } from 'vitest';
import { runBacktest } from '../src/scripts/backtest';

const res = Object.fromEntries(runBacktest(50).map((r) => [r.scenario.id, r]));

describe('월말 예측 백테스트', () => {
  it('정상적인 달(평탄·요일 패턴): 10일째 평균 오차 ≤ 2.5%, 구간 적중률 70~95%', () => {
    for (const id of ['flat', 'weekly']) {
      const r = res[id]!;
      expect(r.day10.mapePct).toBeLessThanOrEqual(2.5);
      expect(r.all.coveragePct).toBeGreaterThanOrEqual(70);
      expect(r.all.coveragePct).toBeLessThanOrEqual(95);
    }
  });

  it('구간 공식 수정으로 모든 시나리오의 적중률이 예전보다 좋아졌다', () => {
    for (const r of Object.values(res)) expect(r.all.coveragePct).toBeGreaterThan(r.legacyCoveragePct);
  });

  it('추세가 있는 달: 추세 감지로 적중률을 끌어올린다(성장 ≥ 20% · 감소 ≥ 35% · 출시 ≥ 40%)', () => {
    expect(res.growth!.all.coveragePct).toBeGreaterThanOrEqual(20);
    expect(res.decline!.all.coveragePct).toBeGreaterThanOrEqual(35);
    expect(res.launch!.all.coveragePct).toBeGreaterThanOrEqual(40);
  });

  it('후반(21일~)에는 어떤 시나리오든 평균 오차 ≤ 5%', () => {
    for (const r of Object.values(res)) expect(r.late.mapePct).toBeLessThanOrEqual(5);
  });
});
