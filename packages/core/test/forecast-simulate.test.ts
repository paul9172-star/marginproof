import { describe, expect, it } from 'vitest';
import {
  backtestMonth,
  backtestPhase,
  burnLevel,
  detectTrend,
  divRoundHalfUp,
  forecastMonth,
  projectedBurnPct,
  simulate,
  stddev,
  summarizeBacktest,
} from '../src';

describe('월말 예측(§4.11)', () => {
  it('경과 10일 → 선형: 4,820,000 ÷ 10 × 31 = 14,942,000', () => {
    const daily = [431_000, 470_000, 480_000, 500_000, 450_000, 420_000, 490_000, 505_000, 562_000, 512_000];
    expect(daily.reduce((a, b) => a + b, 0)).toBe(4_820_000);
    const f = forecastMonth({ dailyKrw: daily, monthDays: 31, firstDow: 2 });
    expect(f.method).toBe('linear');
    expect(f.forecastKrw).toBe(14_942_000);
    // 점선(남은 21일) 합 + 누적 = 예측값 (차트와 KPI가 같은 숫자)
    expect(f.futureDailyKrw).toHaveLength(21);
    expect(f.cumulativeKrw + f.futureDailyKrw.reduce((a, b) => a + b, 0)).toBe(14_942_000);
    expect(f.p10Krw!).toBeLessThan(14_942_000);
    expect(f.p90Krw!).toBeGreaterThan(14_942_000);
  });

  it('경과 2일 이하는 예측 보류', () => {
    expect(forecastMonth({ dailyKrw: [1, 2], monthDays: 31 }).method).toBe('withheld');
  });

  it('예상 소진율과 가드레일 단계', () => {
    expect(projectedBurnPct(14_942_000, 17_860_000)).toBeCloseTo(83.66, 2);
    expect(burnLevel(79.9)).toBe('normal');
    expect(burnLevel(83.7)).toBe('alert');
    expect(burnLevel(104.3)).toBe('downgrade');
    expect(burnLevel(120)).toBe('hardcap');
  });
});

describe('시뮬레이터(§7.4 구조 검산)', () => {
  const usdKrw = 1380;
  // 기준: 월 10,000건 × 기본형 390,000 micros(₩538.2)
  const base = {
    beforeMonthlyMicros: 10_000 * 390_000,
    monthlyTraces: 10_000,
    targetPriceRatio: 1 / 3,
    embeddingMicrosPerTrace: 90,
    qualityBaseline: 94,
    qualityCandidate: 90,
    usdKrw,
  };

  it('기본값(전환 0%, 캐싱 OFF)은 절감을 주장하지 않는다', () => {
    const r = simulate(base, { switchPct: 0, cacheHitRate: 0 });
    expect(r.afterKrw).toBe(r.beforeKrw);
    expect(r.verdict).toBe('no_change');
  });

  it('Haiku 70% 전환: 0.3×538.2 + 0.7×179.4 = ₩287.04/건', () => {
    const r = simulate(base, { switchPct: 0.7, cacheHitRate: 0 });
    expect(r.afterUnitKrw).toBeCloseTo(287.04, 6);
    expect(r.qualityAfter).toBeCloseTo(91.2, 10); // 94 − 0.7×4
  });

  it('+ 캐싱 22%: 287.04×0.78 + 0.22×₩0.1242 = ₩223.92/건, −58.4%', () => {
    const r = simulate(base, { switchPct: 0.7, cacheHitRate: 0.22 });
    expect(r.afterUnitKrw).toBeCloseTo(287.04 * 0.78 + 0.22 * 0.1242, 4);
    expect(r.deltaPct).toBeCloseTo(-58.39, 1);
    expect(r.qualityDelta).toBeCloseTo(-2.8, 10);
    expect(r.verdict).toBe('caution'); // 품질 −2.8점: 허용선(−3) 근처
  });

  it('품질 하락이 3점을 넘으면 reject', () => {
    expect(simulate(base, { switchPct: 1, cacheHitRate: 0 }).verdict).toBe('reject');
  });

  it('Eval 없이 모델을 바꾸면 unmeasured', () => {
    expect(simulate({ ...base, qualityCandidate: null }, { switchPct: 0.5, cacheHitRate: 0 }).verdict).toBe(
      'unmeasured',
    );
  });
});

describe('예측 구간·추세 감지(백테스트 반영)', () => {
  it('구간 = σ·√(R·M/E)·1.2816 — 경과일이 적을수록 넓다', () => {
    const d = [100, 120, 80, 100, 110, 90, 100, 105, 95, 100];
    const f = forecastMonth({ dailyKrw: d, monthDays: 31 });
    const sd = stddev(d);
    expect(f.p90Krw! - f.forecastKrw!).toBe(Math.round(sd * Math.sqrt((21 * 31) / 10) * 1.2816));
    const early = forecastMonth({ dailyKrw: d.slice(0, 3), monthDays: 31 });
    expect((early.p90Krw! - early.forecastKrw!) / early.forecastKrw!).toBeGreaterThan(
      (f.p90Krw! - f.forecastKrw!) / f.forecastKrw!,
    );
  });

  it('p10은 이미 쓴 돈보다 작지 않다', () => {
    const f = forecastMonth({ dailyKrw: [10, 1000, 10], monthDays: 31 });
    expect(f.p10Krw).toBeGreaterThanOrEqual(f.cumulativeKrw);
  });

  it('평탄하면 추세 없음, 꾸준히 늘면 up — 예측값은 선형 그대로, 구간만 넓힌다', () => {
    expect(detectTrend([100, 102, 98, 101, 99, 100, 101], 31).trend).toBeNull();
    expect(detectTrend([100, 101, 99, 100], 31).trend).toBeNull(); // 7일 미만은 판단 보류
    const up = [100, 104, 109, 113, 118, 122, 127, 131, 136, 140];
    const t = detectTrend(up, 31);
    expect(t.trend).toBe('up');
    const f = forecastMonth({ dailyKrw: up, monthDays: 31 });
    expect(f.forecastKrw).toBe(divRoundHalfUp(up.reduce((a, b) => a + b, 0) * 31, 10));
    expect(f.trendForecastKrw).toBe(t.trendForecastKrw);
    expect(f.p90Krw!).toBeGreaterThanOrEqual(t.trendForecastKrw!);
    expect(detectTrend([...up].reverse(), 31).trend).toBe('down');
  });

  it('backtestMonth/summarize: 상수 시계열은 오차 0·적중 100%', () => {
    const rows = backtestMonth(Array(31).fill(1000));
    expect(rows).toHaveLength(28);
    expect(summarizeBacktest(rows)).toMatchObject({ n: 28, mapePct: 0, biasPct: 0, coveragePct: 100 });
    expect(backtestPhase(3)).toBe('early');
    expect(backtestPhase(10)).toBe('mid');
    expect(backtestPhase(25)).toBe('late');
  });
});
