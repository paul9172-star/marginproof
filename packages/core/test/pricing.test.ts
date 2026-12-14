import { describe, expect, it } from 'vitest';
import {
  callCostMicros,
  divRoundHalfUp,
  microsToKrw,
  microsToKrwExact,
  PriceBook,
  roundUnitCostKrw,
  toMicro,
} from '../src';

const book = new PriceBook();
const price = (m: string) => {
  const p = book.find(m);
  if (!p) throw new Error(m);
  return p;
};

describe('정밀도 규칙(§4.9.1)', () => {
  it('정수 half-up 나눗셈', () => {
    expect(divRoundHalfUp(5, 2)).toBe(3);
    expect(divRoundHalfUp(4, 2)).toBe(2);
    expect(divRoundHalfUp(1499, 1000)).toBe(1);
    expect(divRoundHalfUp(1500, 1000)).toBe(2);
    expect(divRoundHalfUp(-1500, 1000)).toBe(-2);
  });

  it('단가는 micro 정수로 보관해 부동소수 오차가 없다', () => {
    expect(toMicro(0.075)).toBe(75_000);
    expect(toMicro(2.5)).toBe(2_500_000);
    // milli 단위였다면 38로 반올림됐을 $0.0375/M도 그대로 보존된다
    expect(toMicro(0.0375)).toBe(37_500);
    const fine = { ...price('gpt-4o-mini'), inputMicro: toMicro(0.0375), outputMicro: 0 };
    expect(callCostMicros({ inputTokens: 1_000_000, outputTokens: 0 }, fine)).toBe(37_500);
    // 0.15 × 40,000 같은 부동소수 계산을 쓰지 않는다
    expect(callCostMicros({ inputTokens: 40_000, outputTokens: 0 }, price('gpt-4o-mini'))).toBe(6_000);
  });

  it('건당 원가 표시: ₩100 미만 1원 단위, 이상 10원 단위', () => {
    expect(roundUnitCostKrw(37.95)).toBe(38);
    expect(roundUnitCostKrw(14.904)).toBe(15);
    expect(roundUnitCostKrw(538.2)).toBe(540);
    expect(roundUnitCostKrw(545)).toBe(550);
    expect(roundUnitCostKrw(99.5)).toBe(100);
  });
});

describe('골든: §7.2 기본형 1건 원가', () => {
  it('고객상담 챗봇 — GPT-4o 5,000/1,500 = $0.0275 = ₩37.95 → ₩38', () => {
    const m = callCostMicros({ inputTokens: 5_000, outputTokens: 1_500 }, price('gpt-4o'));
    expect(m).toBe(27_500);
    expect(microsToKrwExact(m, 1380)).toBeCloseTo(37.95, 10);
    expect(microsToKrw(m, 1380)).toBe(38);
    expect(roundUnitCostKrw(microsToKrwExact(m, 1380))).toBe(38);
  });

  it('자소서 첨삭 — Sonnet 4.5 4단계 합 50,000/16,000 = $0.39 = ₩538.2 → ₩540', () => {
    const p = price('claude-sonnet-4-5');
    const steps = [
      { inputTokens: 4_500, outputTokens: 900 }, // 1. 구조 분석
      { inputTokens: 9_000, outputTokens: 2_000 }, // 2. 첨삭 ×3
      { inputTokens: 9_000, outputTokens: 2_000 },
      { inputTokens: 9_000, outputTokens: 2_000 },
      { inputTokens: 12_000, outputTokens: 3_000 }, // 3. 종합 리포트
      { inputTokens: 6_500, outputTokens: 6_100 }, // 4. 최종 교정
    ];
    const costs = steps.map((s) => callCostMicros(s, p));
    expect(costs[0]).toBe(27_000);
    expect(costs[1]! + costs[2]! + costs[3]!).toBe(171_000);
    expect(costs[4]).toBe(81_000);
    expect(costs[5]).toBe(111_000);
    const total = costs.reduce((a, b) => a + b, 0);
    expect(total).toBe(390_000);
    expect(microsToKrwExact(total, 1380)).toBeCloseTo(538.2, 10);
    expect(roundUnitCostKrw(microsToKrwExact(total, 1380))).toBe(540);
  });

  it('사내 번역기 — GPT-4o-mini 40,000/8,000 = $0.0108 = ₩14.904 → ₩15', () => {
    const m = callCostMicros({ inputTokens: 40_000, outputTokens: 8_000 }, price('gpt-4o-mini'));
    expect(m).toBe(10_800);
    expect(roundUnitCostKrw(microsToKrwExact(m, 1380))).toBe(15);
  });

  it('강등 후보 Haiku 4.5 — 같은 토큰 $0.13 = ₩179.4 (Sonnet의 1/3)', () => {
    const m = callCostMicros({ inputTokens: 50_000, outputTokens: 16_000 }, price('claude-haiku-4-5'));
    expect(m).toBe(130_000);
    expect(microsToKrwExact(m, 1380)).toBeCloseTo(179.4, 10);
  });
});

describe('캐시·미등록 모델', () => {
  it('캐시 읽기·쓰기 단가를 따로 적용한다', () => {
    const m = callCostMicros(
      { inputTokens: 1_000, outputTokens: 0, cachedInputTokens: 10_000, cacheWriteTokens: 2_000 },
      price('claude-sonnet-4-5'),
    );
    // 1,000×3 + 10,000×0.3 + 2,000×3.75 = 3,000 + 3,000 + 7,500
    expect(m).toBe(13_500);
  });

  it('단가표에 없는 모델은 undefined(0원으로 조용히 넣지 않는다)', () => {
    expect(book.find('my-finetuned-model')).toBeUndefined();
  });

  it('모델명 별칭을 흡수한다', () => {
    expect(book.find('claude-sonnet-4.5')?.model).toBe('claude-sonnet-4-5');
    expect(book.find('GPT-4o')?.model).toBe('gpt-4o');
  });

  it('음수·소수 토큰은 거부', () => {
    expect(() => callCostMicros({ inputTokens: -1, outputTokens: 0 }, price('gpt-4o'))).toThrow();
    expect(() => callCostMicros({ inputTokens: 1.5, outputTokens: 0 }, price('gpt-4o'))).toThrow();
  });
});
